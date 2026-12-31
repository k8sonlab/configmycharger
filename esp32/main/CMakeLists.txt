idf_component_register(
  SRCS "main.c" "config.c" "wifi.c" "mqtt_link.c" "web.c" "api.c" "remote.c" "ble.c" "update.c" "usb_link.c" "core/charger.c" "core/bridge.c" "core/capture.c"
  INCLUDE_DIRS "." "core"
  REQUIRES usb bt mqtt esp-tls nvs_flash esp_wifi esp_netif esp_event esp_http_server esp_timer esp_app_format app_update esp_driver_gpio mbedtls lwip)
