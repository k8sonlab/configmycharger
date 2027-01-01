#include "capture.h"

#define CHUNK 30        // registers in one report
#define LARGEST 1024    // bytes; a block size beyond this is not believed
#define CHANNEL_REGISTERS 58
#define WHOLE_BLOCK 0x100 // a channel's block, of which only the start above is known
#define BUILT_IN_SLOTS 8 // read when the list cannot be understood
#define REFUSED_ADDRESS "(code 2)" // the charger has nothing at that address
#define PROBLEMS 24
#define END_ROOM (PROBLEMS * 200 + 64) // the problems and the closing brackets

typedef struct { char text[PROBLEMS][192]; int count; } problems_t; // END_ROOM counts on this

#define NOTE(p, ...) do { if ((p)->count < PROBLEMS) snprintf((p)->text[(p)->count++], sizeof (p)->text[0], __VA_ARGS__); } while (0)

static bool refused(const chg_charger_t *c) { return !c->failed && strstr(c->error, REFUSED_ADDRESS); }

/**
 * Reads into `regs` in parts, so that what arrived before a refusal is kept. Returns the registers that arrived. With
 * `shorter`, a refused read is asked again in smaller parts, for a block that may end before the size asked for.
 */
static int read_parts(chg_charger_t *c, uint8_t fn, uint16_t address, int count, uint16_t *regs, bool shorter, problems_t *p, const char *what) {
  int done = 0, part = CHUNK;
  while (done < count) {
    int n = count - done < part ? count - done : part;
    if (!chg_read(c, fn, (uint16_t)(address + done), n, regs + done)) {
      if (shorter && n > 1 && refused(c)) {
        part = n / 2;
        continue;
      }
      NOTE(p, "%s: %s", what, c->error);
      break;
    }
    done += n;
  }
  return done;
}

/** A block of holding registers as bytes, low byte first. Returns the bytes that arrived. */
static int read_block(chg_charger_t *c, uint16_t address, int length, uint8_t *out, bool shorter, problems_t *p, const char *what) {
  static uint16_t regs[LARGEST / 2];
  int bytes = 2 * read_parts(c, IC_FN_HOLDING, address, (length + 1) / 2, regs, shorter, p, what);
  if (bytes > length) bytes = length; // an odd length ends inside a register
  for (int i = 0; i < bytes; i++) out[i] = (uint8_t)(i % 2 ? regs[i / 2] >> 8 : regs[i / 2]);
  return bytes;
}

/**
 * The live registers of channel 1 or 2. All of it is read again while the status is the "no value" mark. `absent`, when
 * given, tells whether the channel was refused before anything of it arrived.
 */
static int read_channel(chg_charger_t *c, int channel, uint16_t *regs, bool *absent, problems_t *p) {
  char what[16];
  snprintf(what, sizeof what, "Channel %d", channel);
  int got = 0;
  bool answered = false;
  for (int i = 0; i < 4 && (i == 0 || (got > 55 && regs[55] == 0x8000)); i++) {
    got = read_parts(c, IC_FN_INPUT, (uint16_t)(channel * 0x100), CHANNEL_REGISTERS, regs, false, p, what);
    answered = answered || got > 0;
  }
  if (absent) *absent = !answered && refused(c);
  return got;
}

// 55 is the run status, 0 = ready, and 4 the current: both.
static bool idle(const uint16_t *regs, int got) { return got > 55 && regs[55] == 0 && regs[4] == 0; }

static bool all_idle(chg_charger_t *c, int channels, problems_t *p) {
  uint16_t regs[CHANNEL_REGISTERS];
  for (int n = 1; n <= channels; n++) {
    if (!idle(regs, read_channel(c, n, regs, NULL, p))) return false;
  }
  return true;
}

static void hex(json_t *j, const char *name, const uint8_t *bytes, int length) {
  json_key(j, name);
  if (!bytes) { json_text(j, "null"); return; }
  static const char DIGIT[] = "0123456789abcdef";
  json_char(j, '"');
  for (int i = 0; i < length; i++) {
    const char two[2] = { DIGIT[bytes[i] >> 4], DIGIT[bytes[i] & 15] };
    json_put(j, two, sizeof two);
  }
  json_char(j, '"');
}

static int believed(int reported, int usual, problems_t *p, const char *what) {
  if (reported > 0 && reported <= LARGEST) return reported;
  if (reported < 0) NOTE(p, "%s: the charger reports a size of nothing, so %d bytes were read", what, usual);
  else NOTE(p, "%s: the charger reports a size of %d, so %d bytes were read", what, reported, usual);
  return usual;
}

/** The slots to read, ascending. Those of the list, as far as it arrived, else the first few. */
static int slots_of(const uint8_t *list, int length, uint8_t *slots, problems_t *p) {
  int listed = length > 0 ? list[0] : 0;
  int count = length - 2 < listed ? length - 2 : listed;
  uint64_t seen = 0;
  bool good = count > 0 && listed <= IC_MAX_MEMORIES;
  for (int i = 0; good && i < count; i++) {
    uint8_t slot = list[2 + i];
    good = slot < IC_MAX_MEMORIES && !(seen >> slot & 1);
    if (good) seen |= (uint64_t)1 << slot;
  }
  if (!good) {
    NOTE(p, "Memory list: not understood, so only the first %d memories were tried", BUILT_IN_SLOTS);
    seen = (1 << BUILT_IN_SLOTS) - 1;
  } else if (count < listed) {
    NOTE(p, "Memory list: only %d of its %d entries arrived, so only those were tried", count, listed);
  }
  int n = 0;
  for (int slot = 0; slot < IC_MAX_MEMORIES; slot++) {
    if (seen >> slot & 1) slots[n++] = (uint8_t)slot;
  }
  return n;
}

static void memories(chg_charger_t *c, int channels, const uint8_t *list, int list_length, int size, json_t *j, problems_t *p) {
  static uint8_t data[LARGEST];
  uint16_t selected = 0xffff; // stays out of range when it cannot be read, so that nothing is selected
  if (!chg_read(c, IC_FN_HOLDING, IC_SELECT_MEMORY_ADDRESS, 1, &selected)) {
    NOTE(p, "Memories: %s", c->error);
    json_null(j, "selected");
  } else if (selected >= IC_MAX_MEMORIES) {
    NOTE(p, "Memories: skipped, the selected memory reads as %u", selected);
    json_int(j, "selected", selected);
  } else json_int(j, "selected", selected);
  bool usable = !c->failed && selected < IC_MAX_MEMORIES;
  json_open(j, "memories", '[');
  bool asked = false; // a selection was sent, so the earlier one has to be put back
  if (usable) {
    uint8_t slots[IC_MAX_MEMORIES];
    int count = slots_of(list, list_length, slots, p);
    for (int i = 0; i < count && !c->failed; i++) {
      // Room for this memory and for what follows it, so that the file stays whole.
      if (j->size - j->len < (size_t)(2 * size) + END_ROOM) {
        NOTE(p, "Memories: the file is full, so %d of %d were not read", count - i, count);
        break;
      }
      // Someone may start a program on the charger meanwhile: then no further memory is selected.
      if (!all_idle(c, channels, p)) {
        NOTE(p, "Memories: stopped, because a channel is no longer ready. Stop both channels, go to the main screen and try again");
        break;
      }
      asked = true;
      char what[16];
      snprintf(what, sizeof what, "Memory %u", slots[i]);
      if (!chg_select_memory(c, slots[i])) {
        NOTE(p, "%s: %s", what, c->error);
        continue;
      }
      int got = read_block(c, IC_MEMORY_ADDRESS, size, data, false, p, what);
      if (!got) continue;
      json_open(j, NULL, '{');
      json_int(j, "slot", slots[i]);
      hex(j, "data", data, got);
      json_close(j, '}');
    }
  }
  json_close(j, ']');
  if (!asked) return;
  const char *why = c->failed ? "the charger stopped answering" : !all_idle(c, channels, p) ? "a channel is no longer ready"
    : chg_select_memory(c, selected) ? NULL : c->error;
  // This one is never dropped: it takes the last place when the list is full.
  if (why && p->count == PROBLEMS) p->count--;
  if (why) NOTE(p, "Selecting the earlier memory again: %s, so the charger may now have another memory selected (before, it was slot %u)", why, selected);
}

int chg_capture(chg_charger_t *c, const char *app_version, const char *created, json_t *j) {
  static problems_t problems;
  problems_t *p = &problems;
  p->count = 0;
  if (c->failed) { // an earlier answer was missed: wait until a late one must have come
    c->link.sleep_ms(c->link.ctx, c->timeout_ms);
    c->failed = false;
  }
  json_open(j, NULL, '{');
  json_str(j, "format", "icharger-usb-capture");
  json_int(j, "formatVersion", 1);
  json_str(j, "appVersion", app_version);
  json_str(j, "created", created);

  // Registers 1 to 6 are the serial number. Register 0 and 7 to 10 are asked for by themselves.
  uint16_t id, rest[4], all[11];
  bool have_id = chg_read(c, IC_FN_INPUT, 0, 1, &id);
  bool have_rest = have_id && chg_read(c, IC_FN_INPUT, 7, 4, rest);
  if (!have_rest && !c->failed && chg_read(c, IC_FN_INPUT, 0, 11, all)) { // should it only answer from the start
    id = all[0];
    memcpy(rest, all + 7, sizeof rest);
    have_id = have_rest = true;
  }
  if (!have_rest) NOTE(p, "Model: %s", c->error);
  if (!have_id) json_null(j, "info");
  else {
    json_open(j, "info", '{');
    json_int(j, "deviceId", id);
    const char *const names[4] = { "firmware", "hardware", "systemBytes", "memoryBytes" };
    for (int i = 0; i < 4; i++) {
      if (have_rest) json_int(j, names[i], rest[i]);
      else json_null(j, names[i]);
    }
    json_close(j, '}');
  }

  bool ready = !c->failed;
  int channels = 2; // 1 when the charger refuses the second one outright, which is then left out of what follows
  json_open(j, "channels", '[');
  for (int n = 1; n <= 2; n++) {
    uint16_t regs[CHANNEL_REGISTERS];
    bool absent = false;
    int got = c->failed ? 0 : read_channel(c, n, regs, &absent, p);
    if (n == 2 && absent) channels = 1;
    else ready = ready && idle(regs, got);
    if (!got) { json_null(j, NULL); continue; }
    json_open(j, NULL, '[');
    for (int i = 0; i < got; i++) json_int(j, NULL, regs[i]);
    json_close(j, ']');
  }
  json_close(j, ']');

  // Read right away, so that a photo of the screen taken now shows the same moment. A charger that refuses the registers
  // past the known ones leaves the rest of the capture to be read all the same.
  json_open(j, "blocks", '[');
  for (int n = 1; n <= 2; n++) {
    static uint16_t block[WHOLE_BLOCK];
    int got = 0;
    while (n <= channels && !c->failed && got < WHOLE_BLOCK) {
      int count = WHOLE_BLOCK - got < CHUNK ? WHOLE_BLOCK - got : CHUNK;
      if (!chg_read(c, IC_FN_INPUT, (uint16_t)(n * 0x100 + got), count, block + got)) {
        NOTE(p, "Channel %d past register %d: %s", n, got, c->error);
        break;
      }
      got += count;
    }
    if (!got) { json_null(j, NULL); continue; }
    json_open(j, NULL, '[');
    for (int i = 0; i < got; i++) json_int(j, NULL, block[i]);
    json_close(j, ']');
  }
  json_close(j, ']');

  static uint8_t setup[LARGEST], list[IC_ORDER_BYTES];
  int setup_length = 0, list_length = 0;
  if (!c->failed) {
    int size = believed(have_rest ? rest[2] : -1, IC_SYSTEM_BYTES, p, "Charger setup size");
    setup_length = read_block(c, IC_SYSTEM_ADDRESS, size, setup, false, p, "Charger setup");
    list_length = read_block(c, IC_ORDER_ADDRESS, IC_ORDER_BYTES, list, true, p, "Memory list");
  }
  // Selecting a memory is the one write, so not while a channel may be working.
  if (ready && !c->failed) {
    int size = believed(have_rest ? rest[3] : -1, IC_MEMORY_BYTES, p, "Memory size");
    hex(j, "setup", setup_length ? setup : NULL, setup_length);
    hex(j, "list", list_length ? list : NULL, list_length);
    memories(c, channels, list, list_length, size, j, p);
  } else {
    if (!c->failed) NOTE(p, "Memories: skipped, because a channel did not read as ready. Stop both channels, go to the main screen and try again");
    hex(j, "setup", setup_length ? setup : NULL, setup_length);
    hex(j, "list", list_length ? list : NULL, list_length);
    json_null(j, "selected");
    json_open(j, "memories", '[');
    json_close(j, ']');
  }

  json_open(j, "problems", '[');
  for (int i = 0; i < p->count; i++) json_str(j, NULL, p->text[i]);
  json_close(j, ']');
  json_close(j, '}');
  return have_id ? id : 0;
}
