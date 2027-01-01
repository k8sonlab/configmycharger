// What is read from the charger and what is told about it: every message, its topic and when it goes out.
// Plain C with no ESP-IDF calls. Topics are given without the prefix.
#pragma once
#include "charger.h"
#include "model.h"

typedef void (*chg_publish_t)(void *ctx, const char *topic, const char *payload, bool retain);

typedef struct {
  int state;          // what was last told, or -1
  uint32_t since, at; // when the state began, and the last look
  uint32_t live_at;   // when the live values were last sent
  int alert, alert_code;
  bool busy;          // not ready at the last look
} chg_channel_track_t;

typedef struct {
  chg_charger_t charger;
  chg_publish_t publish;
  void *publish_ctx;
  bool (*stopping)(void); // NULL, or true once the program wants to end: a read of the memories then ends early
  const chg_model_t *model; // NULL for a charger that was not read before
  chg_info_t info;
  bool attached, identified, responding;
  int missed;
  chg_channel_track_t channel[2];
  uint32_t live_ms; // the time between two polls, set by the program that polls; the interval command changes it
  bool restart;     // set by the restart command, for the program to act on
  bool held;        // the web editor changed something a moment ago, so the charger is left to it
  uint32_t held_at;
  bool unlocked;    // the web editor left the order lock open
  // Fingerprints of the setup, the list and each memory as last published, so that a read that finds nothing new
  // sends none of them again. 0 until the first one. The programs keep retained messages for a lost connection.
  uint32_t setup_sent, list_sent, memory_sent[IC_MAX_MEMORIES];
  char json[8192];
} chg_bridge_t;

void chg_bridge_init(chg_bridge_t *b, chg_publish_t publish, void *ctx);
/** Tells that there is no charger, over whatever an earlier run left on the server. */
void chg_bridge_announce(chg_bridge_t *b);
/** A charger was plugged in. */
void chg_bridge_attach(chg_bridge_t *b, chg_link_t link, int timeout_ms);
/** Reads both channels. False when the charger stayed silent too long, so that the USB connection should be reopened. */
bool chg_bridge_poll(chg_bridge_t *b);
/**
 * Reads the charger setup and all memories. It selects each memory in turn, so it only runs while both channels are
 * ready, and it ends when one of them starts. The reason is published when it does not finish.
 */
bool chg_bridge_read_memories(chg_bridge_t *b);
/**
 * A command from MQTT: `name` is the last part of the topic cmd/NAME. read_memories; stop and clear with the channel,
 * 1 or 2, as payload; interval with 1 to 60 seconds; restart. An event of type "command" says how it went.
 * The program hands commands over only when the person switched them on, and never a retained one.
 */
void chg_bridge_command(chg_bridge_t *b, const char *name, const char *payload);
void chg_bridge_detach(chg_bridge_t *b);
/**
 * A report of the web editor, passed on to the charger. NULL, or why there is no answer. For a few seconds after one that
 * writes or gets no answer, the bridge leaves the charger alone: no polls, memory reads or MQTT stop and clear, which
 * could come between the editor's steps.
 */
const char *chg_bridge_relay(chg_bridge_t *b, const uint8_t request[IC_REPORT_SIZE], uint8_t reply[IC_REPORT_SIZE]);
/** The web editor went away: closes the order lock if it left it open. */
void chg_bridge_relay_end(chg_bridge_t *b);
/** True when a channel of a connected charger was working at the last look, or about to. */
bool chg_bridge_running(const chg_bridge_t *b);
/** True when both channels were ready at the last look. */
bool chg_bridge_idle(const chg_bridge_t *b);
