// The website's way to the charger: a WebSocket at /api/hid that carries whole USB reports. See api.c.
#pragma once
#include <stdbool.h>
#include "esp_http_server.h"

void api_register(httpd_handle_t server);
/** The server's close function, so that a browser that left is noticed. */
void api_closed(httpd_handle_t server, int socket);
/** True while a signed-in browser has sent something a moment ago. */
bool api_in_use(void);
/** Ends the signed-in browser's connection, for a new password or website control switched off. */
void api_sign_out(httpd_handle_t server);
