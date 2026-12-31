// The website's way to the charger over Bluetooth Low Energy (main/ble.c). Off unless switched on on the setup page.
#pragma once
#include <stdbool.h>

void ble_start(void);
/** True once ble_start() has run, until the next restart. */
bool ble_running(void);
/** True while a browser is signed in over Bluetooth and at work. */
bool ble_in_use(void);
/** Ends the Bluetooth session, if there is one. */
void ble_sign_out(void);
/** Advertises under the name in the settings from now on. */
void ble_rename(void);
/** Forgets the paired devices, which then have to give the PIN again. */
void ble_forget(void);
