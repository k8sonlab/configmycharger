// Who is using the charger from the website, over the network (api.c) or Bluetooth (ble.c): one at a time, signed in
// with the setup page's password. The reports are only passed on (chg_relay), so everything that works over USB works here.
#pragma once
#include <stdbool.h>
#include <stdint.h>

/** Ends one connection of a transport: `id` is its socket, or its Bluetooth connection. */
typedef void (*remote_end_t)(int id);

void remote_start(void);
/**
 * Signs in with "admin:PASSWORD"; `on` is the switch of this transport. NULL, or why not. A new sign-in takes over.
 * `alive`, if not NULL, says whether the connection is still there: one that left while it waited takes over nothing.
 */
const char *remote_sign_in(remote_end_t end, int id, const bool *on, const char *given, bool (*alive)(int id));
/** True if this connection is the one signed in. */
bool remote_signed_in(remote_end_t end, int id);
/**
 * Passes one report on to the charger. False if the connection is to be closed, with why in `why` (or NULL).
 * `answered` says whether `reply` holds the charger's answer.
 */
bool remote_relay(remote_end_t end, int id, const uint8_t *request, uint8_t *reply, bool *answered, const char **why);
/** A connection closed by itself. */
void remote_closed(remote_end_t end, int id);
/** Closes the signed-in connection of this transport, or of any with NULL. */
void remote_sign_out(remote_end_t end);
/** True while someone is signed in and has asked for something lately; over `end` only, unless NULL. */
bool remote_in_use(remote_end_t end);
