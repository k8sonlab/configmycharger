#include "config.h"
#include <string.h>
#include "nvs.h"

config_t config;

#define NAMESPACE "bridge"
#define TEXTS(X) X(wifi_ssid, "ssid") X(wifi_password, "wpass") X(mqtt_uri, "uri") X(mqtt_user, "muser") \
  X(mqtt_password, "mpass") X(mqtt_prefix, "prefix") X(mqtt_ca, "ca") X(admin_password, "admin") \
  X(ntp_server, "ntp") X(name, "name")

void config_load(void) {
  memset(&config, 0, sizeof config);
  strcpy(config.name, DEFAULT_NAME);
  strcpy(config.mqtt_prefix, "icharger");
  strcpy(config.ntp_server, "pool.ntp.org");
  config.poll_seconds = 2;
  config.mqtt = true; // also for settings stored before there was a switch
  nvs_handle_t nvs;
  if (nvs_open(NAMESPACE, NVS_READONLY, &nvs) != ESP_OK) return;
#define LOAD(field, key) { size_t size = sizeof config.field; nvs_get_str(nvs, key, config.field, &size); }
  TEXTS(LOAD)
  uint8_t n;
  if (nvs_get_u8(nvs, "poll", &n) == ESP_OK && n >= 1) config.poll_seconds = n;
  if (nvs_get_u8(nvs, "auto", &n) == ESP_OK) config.auto_read = n;
  if (nvs_get_u8(nvs, "cmds", &n) == ESP_OK) config.commands = n;
  if (nvs_get_u8(nvs, "mqtt", &n) == ESP_OK) config.mqtt = n;
  if (nvs_get_u8(nvs, "remote", &n) == ESP_OK) config.remote = n;
  if (nvs_get_u8(nvs, "ble", &n) == ESP_OK) config.bluetooth = n;
  size_t pin = sizeof config.ble_pin;
  nvs_get_str(nvs, "blepin", config.ble_pin, &pin);
  size_t called = sizeof config.ble_name;
  nvs_get_str(nvs, "blename", config.ble_name, &called);
  nvs_close(nvs);
}

bool config_save(void) {
  nvs_handle_t nvs;
  if (nvs_open(NAMESPACE, NVS_READWRITE, &nvs) != ESP_OK) return false;
  bool ok = true;
#define SAVE(field, key) ok &= nvs_set_str(nvs, key, config.field) == ESP_OK;
  TEXTS(SAVE)
  ok &= nvs_set_u8(nvs, "poll", (uint8_t)config.poll_seconds) == ESP_OK;
  ok &= nvs_set_u8(nvs, "auto", config.auto_read) == ESP_OK;
  ok &= nvs_set_u8(nvs, "cmds", config.commands) == ESP_OK;
  ok &= nvs_set_u8(nvs, "mqtt", config.mqtt) == ESP_OK;
  ok &= nvs_set_u8(nvs, "remote", config.remote) == ESP_OK;
  ok &= nvs_set_u8(nvs, "ble", config.bluetooth) == ESP_OK;
  ok &= nvs_set_str(nvs, "blepin", config.ble_pin) == ESP_OK;
  ok &= nvs_set_str(nvs, "blename", config.ble_name) == ESP_OK;
  ok &= nvs_commit(nvs) == ESP_OK;
  nvs_close(nvs);
  return ok;
}

static void erase(const char *space) {
  nvs_handle_t nvs;
  if (nvs_open(space, NVS_READWRITE, &nvs) != ESP_OK) return;
  nvs_erase_all(nvs);
  nvs_commit(nvs);
  nvs_close(nvs);
}

void config_forget_devices(void) { erase("nimble_bond"); } // where NimBLE keeps them

void config_erase(void) {
  erase(NAMESPACE);
  config_forget_devices();
}
