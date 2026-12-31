// The website's way to the charger over Bluetooth Low Energy (main/ble.c). Off unless switched on on the setup page.
#pragma once
#include <stdbool.h>

void ble_start(void);
/** True once ble_start() has run, until the next restart. */
bool ble_running(void);
/** NULL while the bridge can be found over Bluetooth or has a browser connected, or else why not. */
const char *ble_problem(void);
/** How the last pairing since the start went, or NULL if none was tried. The log is not to be had over USB. */
const char *ble_pairing(void);
/** The name it is listed under. */
const char *ble_name(void);
/** True while a browser is signed in over Bluetooth and at work. */
bool ble_in_use(void);
/** Ends the Bluetooth session, if there is one. */
void ble_sign_out(void);
/** Advertises under the name in the settings from now on. */
void ble_rename(void);
/** Forgets the paired devices, which then have to give the PIN again. */
void ble_forget(void);
