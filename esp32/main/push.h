// A trial of phone alerts: one message to the browser of an alert code (web/push-test.ts), through its maker's push
// service. The code is kept only until the message is sent.
#pragma once

/** Sends a test alert in `seconds`. Returns why not, or NULL. */
const char *push_test(const char *code, int seconds);

/** How the last test went, or NULL before the first. */
const char *push_state(void);
