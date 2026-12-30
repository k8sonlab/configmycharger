// iCharger bridge: reads a charger over USB and publishes what it reads to MQTT. See esp32/README.md.
#include <stdio.h>
#include "driver/gpio.h"
#include "esp_app_desc.h"
#include "esp_log.h"
#include "esp_netif_sntp.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "nvs_flash.h"
#include "app.h"
#include "bridge.h"
#include "config.h"
#include "mqtt_link.h"
#include "update.h"
#include "usb_link.h"
#include "web.h"
#include "wifi.h"

#define BOOT_BUTTON GPIO_NUM_0
#define CHARGER_TIMEOUT_MS 3000
#define ABOUT_EVERY_S 30

static TaskHandle_t bridge_task_handle;
static volatile bool read_wanted;
static volatile bool channel_running;
static volatile uint32_t looks; // rounds of the bridge's task
static QueueHandle_t commands;
static char charger_text[48] = "none";

void app_read_memories(void) {
  read_wanted = true;
  xTaskNotifyGive(bridge_task_handle);
}

const char *app_charger_text(void) { return charger_text; }

bool app_channel_running(void) {
  uint32_t before = looks;
  xTaskNotifyGive(bridge_task_handle);
  // Two rounds: one may have been under way already. A charger that does not answer makes this give up.
  for (int i = 0; i < 100 && looks - before < 2; i++) {
    vTaskDelay(pdMS_TO_TICKS(50));
    if (looks - before == 1) xTaskNotifyGive(bridge_task_handle);
  }
  return channel_running;
}

/** Called by the MQTT client's task; the bridge's task runs the command. */
static void queue_command(const mqtt_command_t *command) {
  if (xQueueSend(commands, command, 0) == pdTRUE && bridge_task_handle) xTaskNotifyGive(bridge_task_handle);
}

static void about(void) {
  char ip[16], json[256];
  int rssi;
  wifi_status(ip, sizeof ip, &rssi);
  snprintf(json, sizeof json, "{\"version\":\"%s\",\"ip\":\"%s\",\"rssi\":%d,\"uptime_s\":%lld,\"free_heap\":%lu,\"restart_reason\":%d}",
    esp_app_get_description()->version, ip, rssi, (long long)(esp_timer_get_time() / 1000000), (unsigned long)esp_get_free_heap_size(), (int)esp_reset_reason());
  mqtt_send(NULL, "bridge", json, true);
}

/** The only task that talks to the charger and to MQTT. */
static void bridge_task(void *unused) {
  static chg_bridge_t bridge;
  chg_bridge_init(&bridge, mqtt_send, NULL);
  bridge.live_ms = config.poll_seconds * 1000;
  chg_bridge_announce(&bridge);
  bool open = false, auto_pending = false;
  int64_t told = 0;
  for (;;) {
    chg_link_t link;
    if (open && usb_link_gone()) {
      usb_link_close();
      chg_bridge_detach(&bridge);
      open = false;
    }
    if (!open && usb_link_open(&link)) {
      open = true;
      auto_pending = config.auto_read;
      chg_bridge_attach(&bridge, link, CHARGER_TIMEOUT_MS);
    }
    mqtt_command_t command;
    while (xQueueReceive(commands, &command, 0) == pdTRUE) {
      chg_bridge_command(&bridge, command.name, command.payload);
      int seconds = (int)(bridge.live_ms / 1000);
      if (seconds != config.poll_seconds) {
        config.poll_seconds = seconds;
        config_save();
      }
      if (bridge.restart) {
        mqtt_catch_up();
        vTaskDelay(pdMS_TO_TICKS(1000)); // the answer goes out first
        esp_restart();
      }
    }
    if (read_wanted) {
      read_wanted = false;
      auto_pending = false;
      chg_bridge_read_memories(&bridge);
    } else if (open && !chg_bridge_poll(&bridge)) {
      // Silent for too long: open the connection again.
      usb_link_close();
      chg_bridge_detach(&bridge);
      open = false;
      vTaskDelay(pdMS_TO_TICKS(3000));
    }
    if (open && auto_pending && chg_bridge_idle(&bridge)) {
      auto_pending = false;
      chg_bridge_read_memories(&bridge);
    }
    snprintf(charger_text, sizeof charger_text, "%s", !open ? "none" : !bridge.responding ? "not answering" : bridge.model ? bridge.model->name : "unknown model");
    if (!told || esp_timer_get_time() - told > ABOUT_EVERY_S * 1000000LL) {
      told = esp_timer_get_time();
      about();
    }
    channel_running = chg_bridge_running(&bridge);
    looks++;
    if (wifi_connected()) update_confirm();
    mqtt_catch_up();
    ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(config.poll_seconds * 1000));
  }
}

/** A short press reads the memories; holding it for five seconds erases the settings. */
static void button_task(void *unused) {
  gpio_config_t pin = { .pin_bit_mask = 1ULL << BOOT_BUTTON, .mode = GPIO_MODE_INPUT, .pull_up_en = GPIO_PULLUP_ENABLE };
  ESP_ERROR_CHECK(gpio_config(&pin));
  int held = 0; // in steps of 50 ms
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(50));
    if (!gpio_get_level(BOOT_BUTTON)) {
      if (++held == 100) {
        config_erase();
        esp_restart();
      }
    } else {
      if (held >= 1 && held < 40) app_read_memories();
      held = 0;
    }
  }
}

void app_main(void) {
  esp_err_t err = nvs_flash_init();
  if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
    ESP_ERROR_CHECK(nvs_flash_erase());
    err = nvs_flash_init();
  }
  ESP_ERROR_CHECK(err);
  config_load();
  update_watch();
  wifi_start();
  esp_sntp_config_t sntp = ESP_NETIF_SNTP_DEFAULT_CONFIG(config.ntp_server);
  esp_netif_sntp_init(&sntp);
  commands = xQueueCreate(8, sizeof(mqtt_command_t));
  mqtt_start(config.commands ? queue_command : NULL);
  usb_start();
  xTaskCreate(bridge_task, "bridge", 10240, NULL, 5, &bridge_task_handle);
  xTaskCreate(button_task, "button", 3072, NULL, 4, NULL);
  web_start();
}
