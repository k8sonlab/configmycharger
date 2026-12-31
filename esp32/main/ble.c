// The website over Bluetooth Low Energy, for when there is no network. Like api.c, it only passes the editor's USB
// reports on (remote.c). The editor's side is web/ble.ts.
//
// Service 6b1c0001-6f0a-4b5e-9a3d-1c2e7f8a9b10, with two characteristics. Both can only be written by a device that
// was paired with the PIN, so the link is encrypted before anything is sent.
//   ...0002 (write, notify): sign-in. The browser writes "admin:PASSWORD", the user and password of the setup page. The
//     answer is the text "ok", or why not, after which the bridge disconnects.
//   The browser first writes one byte to ...0003, which is ignored, so that the password is not sent before the link
//   is encrypted.
//   ...0003 (write, notify): two bytes that number the request, and the 64 bytes of a report. The answer has the same
//     number and the charger's 64 bytes, or nothing after the number when there is no answer.
// Advertised under its Bluetooth name, or the device name. One browser at a time: a new sign-in takes over, also from the network.
#include "ble.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "esp_log.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "host/ble_hs.h"
#include "host/ble_store.h"
#include "host/util/util.h"
#include "nimble/nimble_port.h"
#include "nimble/nimble_port_freertos.h"
#include "services/gap/ble_svc_gap.h"
#include "services/gatt/ble_svc_gatt.h"
#include "charger.h"
#include "config.h"
#include "remote.h"
#include "update.h"

void ble_store_config_init(void); // NimBLE's storage of the paired devices has no header for this

#define NUMBER 2
#define MESSAGE (NUMBER + IC_REPORT_SIZE)
#define SIGN_IN_US (90 * 1000000LL) // to type the PIN and sign in, or the connection is ended

// 6b1c000x-6f0a-4b5e-9a3d-1c2e7f8a9b10, the last byte first.
#define UUID(n) BLE_UUID128_INIT(0x10, 0x9b, 0x8a, 0x7f, 0x2e, 0x1c, 0x3d, 0x9a, 0x5e, 0x4b, 0x0a, 0x6f, n, 0x00, 0x1c, 0x6b)
static const ble_uuid128_t SERVICE = UUID(1), SIGN_IN = UUID(2), REPORT = UUID(3);
static const char *TAG = "ble";

static uint16_t sign_in_handle, report_handle;
static uint8_t address_type;
static bool running;
static char problem[64] = "Still starting"; // why it cannot be found; empty while it can

static void failed(const char *what, int code) {
  snprintf(problem, sizeof problem, "%s (error %d)", what, code);
  ESP_LOGE(TAG, "%s", problem);
}
static int pin_tries; // since the last pairing that worked
static char pairing[96]; // how the last one went, for the setup page
static esp_timer_handle_t advertise_again, waiting_check;
// The open connections. A session is known by `id`, which is not used again as the radio's handles are, so that nothing
// meant for a connection that left reaches the one after it.
typedef struct {
  bool open, waiting /* to sign in */, tried /* the PIN, without success yet */;
  uint16_t connection;
  int id;
  int64_t since;
} link_t;
static link_t links[CONFIG_BT_NIMBLE_MAX_CONNECTIONS];
static int last_id;
static portMUX_TYPE guard = portMUX_INITIALIZER_UNLOCKED; // around `links`, which several tasks look at

// What was written, for the task below: the radio's own task must not wait for the charger.
typedef struct {
  int id;
  bool sign_in;
  uint8_t length;
  uint8_t data[80];
} message_t;
static QueueHandle_t messages;

static void advertise(void);

bool ble_running(void) { return running; }

/** A copy of the open connection with this handle, or with this id; `open` is false if there is none. */
static link_t find(bool by_id, int value) {
  link_t found = { 0 };
  taskENTER_CRITICAL(&guard);
  for (int i = 0; i < CONFIG_BT_NIMBLE_MAX_CONNECTIONS; i++)
    if (links[i].open && (by_id ? links[i].id == value : links[i].connection == value)) found = links[i];
  taskEXIT_CRITICAL(&guard);
  return found;
}

static void keep(const link_t *link) {
  taskENTER_CRITICAL(&guard);
  for (int i = 0; i < CONFIG_BT_NIMBLE_MAX_CONNECTIONS; i++)
    if (links[i].open && links[i].id == link->id) links[i] = *link;
  taskEXIT_CRITICAL(&guard);
}

static void opened(uint16_t connection) {
  taskENTER_CRITICAL(&guard);
  for (int i = 0; i < CONFIG_BT_NIMBLE_MAX_CONNECTIONS; i++) {
    if (links[i].open) continue;
    links[i] = (link_t){ .open = true, .waiting = true, .connection = connection, .id = ++last_id, .since = esp_timer_get_time() };
    break;
  }
  taskEXIT_CRITICAL(&guard);
}

static void gone(int id) {
  taskENTER_CRITICAL(&guard);
  for (int i = 0; i < CONFIG_BT_NIMBLE_MAX_CONNECTIONS; i++)
    if (links[i].id == id) links[i].open = false;
  taskEXIT_CRITICAL(&guard);
}

static bool alive(int id) { return find(true, id).open; }

static void end(int id) {
  link_t link = find(true, id);
  if (link.open) ble_gap_terminate(link.connection, BLE_ERR_REM_USER_CONN_TERM);
}

bool ble_in_use(void) { return running && remote_in_use(end); }

void ble_sign_out(void) {
  if (running) remote_sign_out(end);
}

void ble_forget(void) {
  if (!running) {
    config_forget_devices();
    return;
  }
  // Also the connections that did not sign in: they were paired with the old PIN.
  for (int i = 0; i < CONFIG_BT_NIMBLE_MAX_CONNECTIONS; i++) {
    taskENTER_CRITICAL(&guard);
    link_t link = links[i];
    links[i].open = false;
    taskEXIT_CRITICAL(&guard);
    if (!link.open) continue;
    remote_closed(end, link.id);
    ble_gap_terminate(link.connection, BLE_ERR_REM_USER_CONN_TERM);
  }
  ble_store_clear();
}

// The name in the Bluetooth list: the one set for it, or the device name. The editor finds the bridge by its service.
const char *ble_name(void) { return config.ble_name[0] ? config.ble_name : config.name; }

void ble_rename(void) {
  if (!running) return;
  ble_svc_gap_device_name_set(ble_name());
  ble_gap_adv_stop();
  advertise(); // not while guessing is blocked
}

/** False if it did not go out. */
static bool notify(int id, uint16_t handle, const void *data, size_t length) {
  link_t link = find(true, id);
  if (!link.open) return false;
  struct os_mbuf *out = ble_hs_mbuf_from_flat(data, length);
  return out && !ble_gatts_notify_custom(link.connection, handle, out);
}

/** Says why, and ends the connection. */
static void turn_away(int id, const char *why) {
  notify(id, sign_in_handle, why, strlen(why));
  vTaskDelay(pdMS_TO_TICKS(300)); // the text goes out first
  end(id);
}

static void work(void *unused) {
  message_t m;
  for (;;) {
    xQueueReceive(messages, &m, portMAX_DELAY);
    link_t link = find(true, m.id);
    if (!link.open) continue; // it left while this waited
    if (m.sign_in) {
      m.data[m.length] = 0;
      // A paired browser reached the bridge, so a new version is fit to stay, also where there is no Wi-Fi.
      update_confirm();
      // A report has to fit into one notification. Browsers ask for a large enough size by themselves.
      const char *why = ble_att_mtu(link.connection) < MESSAGE + 3 ? "MTU too small"
        : remote_sign_in(end, m.id, &config.bluetooth, (const char *)m.data, alive);
      if (why) turn_away(m.id, why);
      else if (!notify(m.id, sign_in_handle, "ok", 2)) end(m.id);
      continue;
    }
    if (m.length != MESSAGE || !config.bluetooth) continue;
    uint8_t answer[MESSAGE] = { m.data[0], m.data[1] };
    bool answered;
    const char *why;
    if (remote_relay(end, m.id, m.data + NUMBER, answer + NUMBER, &answered, &why)) {
      if (!notify(m.id, report_handle, answer, answered ? MESSAGE : NUMBER)) end(m.id);
    } else if (why) turn_away(m.id, why);
  }
}

static int written(uint16_t connection, uint16_t handle, struct ble_gatt_access_ctxt *ctxt, void *sign_in) {
  if (ctxt->op != BLE_GATT_ACCESS_OP_WRITE_CHR) return BLE_ATT_ERR_UNLIKELY;
  // The flags below ask for this already; a link that is not paired with the PIN gets nothing in either way.
  struct ble_gap_conn_desc desc;
  if (ble_gap_conn_find(connection, &desc) || !desc.sec_state.encrypted || !desc.sec_state.authenticated) return BLE_ATT_ERR_INSUFFICIENT_AUTHEN;
  link_t link = find(false, connection);
  if (!link.open) return BLE_ATT_ERR_UNLIKELY;
  message_t m = { .id = link.id, .sign_in = sign_in != NULL };
  uint16_t length = 0;
  if (ble_hs_mbuf_to_flat(ctxt->om, m.data, sizeof m.data - 1, &length)) return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
  m.length = (uint8_t)length;
  return xQueueSend(messages, &m, 0) == pdTRUE ? 0 : BLE_ATT_ERR_INSUFFICIENT_RES;
}

#define WRITE_PAIRED (BLE_GATT_CHR_F_WRITE | BLE_GATT_CHR_F_WRITE_ENC | BLE_GATT_CHR_F_WRITE_AUTHEN | BLE_GATT_CHR_F_NOTIFY)

static const struct ble_gatt_svc_def SERVICES[] = {
  { .type = BLE_GATT_SVC_TYPE_PRIMARY, .uuid = &SERVICE.u, .characteristics = (struct ble_gatt_chr_def[]){
      { .uuid = &SIGN_IN.u, .access_cb = written, .arg = (void *)1, .flags = WRITE_PAIRED, .val_handle = &sign_in_handle },
      { .uuid = &REPORT.u, .access_cb = written, .flags = WRITE_PAIRED, .val_handle = &report_handle },
      { 0 } } },
  { 0 },
};

/** A connection that did not sign in is not left to block others. */
static void check_waiting(void *unused) {
  for (int i = 0; i < CONFIG_BT_NIMBLE_MAX_CONNECTIONS; i++) {
    taskENTER_CRITICAL(&guard);
    link_t link = links[i];
    bool late = link.open && link.waiting && esp_timer_get_time() - link.since >= SIGN_IN_US;
    if (late) links[i].waiting = false;
    taskEXIT_CRITICAL(&guard);
    if (late && !remote_signed_in(end, link.id)) end(link.id);
  }
}

static void again(void *unused) { advertise(); }
static bool blocked(void) { return esp_timer_is_active(advertise_again); }

const char *ble_pairing(void) { return pairing[0] ? pairing : NULL; }

/** NimBLE's status of a pairing: 0x400 or 0x500 with the Security Manager's reason, by the bridge or by the device. */
static void pairing_failed(int status) {
  int side = status & 0xff00, reason = status & 0xff;
  const char *what = side != 0x400 && side != 0x500 ? "broken off"
    : reason == 0x04 || reason == 0x0b ? "the PIN did not match"
    : reason == 0x01 ? "no PIN was entered" : "refused";
  snprintf(pairing, sizeof pairing, "failed, %s (error 0x%x, by the %s)", what, status, side == 0x500 ? "device" : "bridge");
  ESP_LOGW(TAG, "Pairing %s", pairing);
}

const char *ble_problem(void) {
  if (running && blocked()) return "Hidden for a while after wrong PINs. A restart ends the wait";
  return problem[0] ? problem : NULL;
}

/**
 * A try tells a guesser something about a fixed PIN, also one that is broken off. So tries count when they start, and
 * when the third or a later one in a row has failed, the bridge is not to be found for a while, longer each time.
 * After the wait there is one more try.
 */
static void failed_try(link_t *link) {
  if (!link->tried) return;
  link->tried = false;
  keep(link);
  if (pin_tries < 3 || blocked()) return;
  int minutes = pin_tries - 2 > 30 ? 30 : pin_tries - 2;
  ESP_LOGW(TAG, "%d pairings without success, not to be found for %d min", pin_tries, minutes);
  ble_gap_adv_stop();
  esp_timer_start_once(advertise_again, (uint64_t)minutes * 60 * 1000000);
}

static int on_gap(struct ble_gap_event *event, void *unused) {
  struct ble_gap_conn_desc desc;
  link_t link;
  switch (event->type) {
    case BLE_GAP_EVENT_CONNECT:
      if (event->connect.status) advertise();
      else {
        if (blocked()) {
          ble_gap_terminate(event->connect.conn_handle, BLE_ERR_REM_USER_CONN_TERM);
          break;
        }
        opened(event->connect.conn_handle);
        advertise(); // a second browser can then take over
      }
      break;
    case BLE_GAP_EVENT_DISCONNECT:
      link = find(false, event->disconnect.conn.conn_handle);
      if (link.open) {
        if (link.tried) snprintf(pairing, sizeof pairing, "failed, the device disconnected (reason 0x%x)", event->disconnect.reason);
        failed_try(&link);
        gone(link.id);
        remote_closed(end, link.id);
      }
      advertise();
      break;
    case BLE_GAP_EVENT_ADV_COMPLETE:
      advertise();
      break;
    case BLE_GAP_EVENT_PASSKEY_ACTION:
      link = find(false, event->passkey.conn_handle);
      if (link.open && event->passkey.params.action == BLE_SM_IOACT_DISP && !blocked() && config.ble_pin[0]) {
        // The bridge has no screen: the PIN is the one set on the setup page.
        struct ble_sm_io io = { .action = BLE_SM_IOACT_DISP, .passkey = (uint32_t)strtoul(config.ble_pin, NULL, 10) };
        pin_tries++;
        link.tried = true;
        keep(&link);
        int err = ble_sm_inject_io(event->passkey.conn_handle, &io);
        snprintf(pairing, sizeof pairing, "waiting for the PIN");
        if (err) failed("Could not give the PIN", err);
      } else ble_gap_terminate(event->passkey.conn_handle, BLE_ERR_REM_USER_CONN_TERM);
      break;
    case BLE_GAP_EVENT_ENC_CHANGE:
      link = find(false, event->enc_change.conn_handle);
      if (event->enc_change.status) {
        pairing_failed(event->enc_change.status);
        if (link.open) failed_try(&link);
        ble_gap_terminate(event->enc_change.conn_handle, BLE_ERR_REM_USER_CONN_TERM);
      } else if (!ble_gap_conn_find(event->enc_change.conn_handle, &desc) && desc.sec_state.authenticated) {
        pin_tries = 0;
        snprintf(pairing, sizeof pairing, "worked");
        link.tried = false;
        if (link.open) keep(&link);
      }
      break;
    case BLE_GAP_EVENT_REPEAT_PAIRING:
      // The other side forgot the pairing and asks again: the old one goes, and the PIN is asked for.
      if (!ble_gap_conn_find(event->repeat_pairing.conn_handle, &desc)) ble_store_util_delete_peer(&desc.peer_id_addr);
      return BLE_GAP_REPEAT_PAIRING_RETRY;
  }
  return 0;
}

static void advertise(void) {
  if (blocked() || ble_gap_adv_active()) return;
  struct ble_hs_adv_fields fields = { .flags = BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP, .uuids128 = &SERVICE, .num_uuids128 = 1, .uuids128_is_complete = 1 };
  struct ble_hs_adv_fields answer = { .name = (const uint8_t *)ble_name(), .name_len = strnlen(ble_name(), 29), .name_is_complete = strlen(ble_name()) <= 29 };
  struct ble_gap_adv_params params = { .conn_mode = BLE_GAP_CONN_MODE_UND, .disc_mode = BLE_GAP_DISC_MODE_GEN };
  int err = ble_gap_adv_set_fields(&fields);
  if (!err) err = ble_gap_adv_rsp_set_fields(&answer);
  if (!err) err = ble_gap_adv_start(address_type, NULL, BLE_HS_FOREVER, &params, on_gap, NULL);
  // With both connections taken it cannot be found until one ends, which starts the advertising again.
  if (err == BLE_HS_ENOMEM) snprintf(problem, sizeof problem, "Not visible: both connections are taken");
  else if (err) failed("Could not advertise", err);
  else problem[0] = 0;
}

static void synced(void) {
  int err = ble_hs_util_ensure_addr(0);
  if (!err) err = ble_hs_id_infer_auto(0, &address_type);
  if (err) failed("No Bluetooth address", err);
  else advertise();
}

static void host(void *unused) {
  nimble_port_run();
  nimble_port_freertos_deinit();
}

void ble_start(void) {
  esp_err_t started = nimble_port_init();
  if (started != ESP_OK) {
    failed("Did not start", started);
    return;
  }
  ble_hs_cfg.sync_cb = synced;
  ble_hs_cfg.store_status_cb = ble_store_util_status_rr; // the oldest pairing goes when there is no room
  // LE Secure Connections with the PIN. The bridge counts as a device that shows it.
  ble_hs_cfg.sm_io_cap = BLE_SM_IO_CAP_DISP_ONLY;
  ble_hs_cfg.sm_bonding = 1;
  ble_hs_cfg.sm_mitm = 1;
  ble_hs_cfg.sm_sc = 1;
  ble_hs_cfg.sm_our_key_dist = BLE_SM_PAIR_KEY_DIST_ENC | BLE_SM_PAIR_KEY_DIST_ID;
  ble_hs_cfg.sm_their_key_dist = BLE_SM_PAIR_KEY_DIST_ENC | BLE_SM_PAIR_KEY_DIST_ID;
  ble_svc_gap_init();
  ble_svc_gatt_init();
  ESP_ERROR_CHECK(ble_gatts_count_cfg(SERVICES));
  ESP_ERROR_CHECK(ble_gatts_add_svcs(SERVICES));
  ble_svc_gap_device_name_set(ble_name());
  ble_store_config_init();
  const esp_timer_create_args_t a = { .callback = again, .name = "ble_advertise" }, w = { .callback = check_waiting, .name = "ble_sign_in" };
  ESP_ERROR_CHECK(esp_timer_create(&a, &advertise_again));
  ESP_ERROR_CHECK(esp_timer_create(&w, &waiting_check));
  ESP_ERROR_CHECK(esp_timer_start_periodic(waiting_check, 10 * 1000000ULL));
  messages = xQueueCreate(4, sizeof(message_t));
  xTaskCreate(work, "ble_work", 4096, NULL, 5, NULL);
  running = true;
  nimble_port_freertos_init(host);
}
