// What the person sets on the setup page, kept in flash.
#pragma once
#include <stdbool.h>

#define DEFAULT_NAME "icharger-bridge"

typedef struct {
  char name[33];            // what the bridge calls itself to the DHCP server
  char wifi_ssid[33], wifi_password[65];
  char mqtt_uri[129], mqtt_user[65], mqtt_password[65];
  char mqtt_prefix[65];
  char ntp_server[65];      // where the clock is set from
  char mqtt_ca[4000];       // PEM of a private certificate authority, or empty for the public ones
  char admin_password[65];  // for the setup page
  int poll_seconds;
  bool mqtt;                // publish to the MQTT server; on unless switched off
  bool commands;            // take commands from MQTT
  bool remote;              // let the web editor use the charger over the network; off unless switched on
  bool bluetooth;           // let the web editor use the charger over Bluetooth; off unless switched on
  char ble_pin[7];          // the six digits asked for when a device is paired
  char ble_name[30];        // the name in the Bluetooth list, or empty for the device name
  bool auto_read;           // read the memories when a charger is plugged in and idle
} config_t;

extern config_t config;

void config_load(void);
bool config_save(void);
void config_erase(void);
/** Forgets the paired Bluetooth devices, while Bluetooth is not running. */
void config_forget_devices(void);
