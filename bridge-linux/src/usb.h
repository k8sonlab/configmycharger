// The charger on the computer's USB.
#pragma once
#include "charger.h"

/** Opens the first charger that is plugged in. False when there is none, or it cannot be opened. */
bool usb_link_open(chg_link_t *link);
bool usb_link_gone(void);
void usb_link_close(void);
