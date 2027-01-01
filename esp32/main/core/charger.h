// Reading a charger over USB: Modbus inside 64-byte HID reports, as in src/core/usb.ts (see docs/usb.md).
// Plain C with no ESP-IDF calls, so that it also runs in the tests on a computer.
//
// The bridge itself writes the memory selection (chg_select_memory), the channel selection (chg_select_channel), the stop
// order (chg_stop_order) and its lock. So nothing it does on its own, MQTT commands included, can start anything or
// change a setting or a memory. Only chg_relay() can: it passes a request of the web editor on to the charger, which
// starts, stops and writes as over USB, and it knows no other addresses than mayWrite() in src/core/usb.ts.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define IC_REPORT_SIZE 64
#define IC_USB_VENDOR 0x0483
#define IC_USB_PRODUCT 0x5751 // shared by several models, so the model is read from the charger
#define IC_SYSTEM_BYTES 0xb4
#define IC_MEMORY_BYTES 0xc0
#define IC_MAX_MEMORIES 64
#define IC_ORDER_BYTES (2 + IC_MAX_MEMORIES)
#define IC_MAX_CELLS 16

#define IC_FN_HOLDING 3
#define IC_FN_INPUT 4
#define IC_SYSTEM_ADDRESS 0x8400
#define IC_ORDER_ADDRESS 0x8800
#define IC_MEMORY_ADDRESS 0x8c00
#define IC_SELECT_MEMORY_ADDRESS 0x8001
#define IC_SELECT_CHANNEL_ADDRESS 0x8002 // 0 = CH-1, 1 = CH-2
#define IC_ORDER_LOCK_ADDRESS 0x8003
#define IC_ORDER_ADDRESS_GIVE 0x8004

/** Carries whole reports. */
typedef struct {
  bool (*send)(void *ctx, const uint8_t report[IC_REPORT_SIZE]);
  /** The next report, or false when none came in time. */
  bool (*receive)(void *ctx, uint8_t report[IC_REPORT_SIZE], int timeout_ms);
  void (*drain)(void *ctx); // drops reports that arrived without being asked for
  uint32_t (*now_ms)(void *ctx);
  void (*sleep_ms)(void *ctx, int ms);
  void *ctx;
} chg_link_t;

typedef struct {
  chg_link_t link;
  int timeout_ms;
  bool failed;      // an answer was missed: a late one could be taken for the next one, until chg_recover()
  uint16_t id;      // the device ID of the first answer
  int cells;        // the cell registers to read; fewer once a model with fewer cells is known
  char error[64];   // why the last call returned false
} chg_charger_t;

typedef struct {
  uint16_t device_id, firmware, hardware, system_bytes, memory_bytes;
} chg_info_t;

typedef struct {
  uint16_t run; // 0 = ready; see state.h
  uint16_t error;
  uint16_t control; // what limits the channel now, as on the charger's screen; 0x8000 for none
  double input_v, output_v, current_a; // the current is negative while discharging
  int32_t capacity_mah; // signed: small negative numbers have been seen
  double internal_c, external_c;
  int cell_count;
  uint16_t cells_mv[IC_MAX_CELLS]; // only the cells that are connected
  double cells_mohm[IC_MAX_CELLS];
  uint8_t question; // the number of the question that waits on the charger's screen, or 0
  double time_s, power_w, pack_mohm, line_mohm;
  bool balancing;
  uint16_t cycles;
} chg_status_t;

void chg_init(chg_charger_t *c, chg_link_t link, int timeout_ms);
bool chg_read(chg_charger_t *c, uint8_t fn, uint16_t address, int count, uint16_t *out);
/** Holding registers as the bytes a .bak has: low byte first. `length` is even. */
bool chg_read_bytes(chg_charger_t *c, uint16_t address, int length, uint8_t *out);
/** Picks the memory that the next read of 0x8C00 returns, and checks that it was picked. */
bool chg_select_memory(chg_charger_t *c, int slot);
bool chg_info(chg_charger_t *c, chg_info_t *out);
/** Picks the channel (0 or 1) that the next order is for, and checks that it was picked. */
bool chg_select_channel(chg_charger_t *c, int index);
/** Stops the selected channel; one that is stopped already has its results cleared. */
bool chg_stop_order(chg_charger_t *c);
/** Closes the order lock that a relayed request left open. */
bool chg_lock_orders(chg_charger_t *c);
/**
 * Sends a whole report that the web editor made and returns the charger's answer to it, also a refusal. NULL, or why
 * there is no answer. Only reads and the writes that the editor makes are sent.
 */
const char *chg_relay(chg_charger_t *c, const uint8_t request[IC_REPORT_SIZE], uint8_t reply[IC_REPORT_SIZE]);
/** `channel` is 1 or 2. */
bool chg_channel(chg_charger_t *c, int channel, chg_status_t *out);
/** After a missed answer: waits until a late reply must have come, then checks that the same charger answers. */
bool chg_recover(chg_charger_t *c);
