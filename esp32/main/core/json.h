// A small JSON writer into a fixed buffer. When it does not fit, `overflow` is set.
#pragma once
#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

typedef struct { char *buf; size_t size, len; bool overflow, comma; } json_t;

static inline void json_start(json_t *j, char *buf, size_t size) {
  *j = (json_t){ .buf = buf, .size = size };
  buf[0] = 0;
}

/** `n` bytes as they are. What does not fit is cut off, and sets `overflow`. */
static inline void json_put(json_t *j, const char *bytes, size_t n) {
  size_t room = j->size - j->len - 1;
  if (n > room) {
    j->overflow = true;
    n = room;
  }
  memcpy(j->buf + j->len, bytes, n);
  j->len += n;
  j->buf[j->len] = 0;
}

static inline void json_char(json_t *j, char c) { json_put(j, &c, 1); }
static inline void json_text(json_t *j, const char *text) { json_put(j, text, strlen(text)); }

static inline void json_format(json_t *j, const char *format, ...) {
  va_list args;
  va_start(args, format);
  int n = vsnprintf(j->buf + j->len, j->size - j->len, format, args);
  va_end(args);
  if (n < 0 || (size_t)n >= j->size - j->len) { j->overflow = true; j->len = j->size - 1; }
  else j->len += (size_t)n;
}

static inline void json_string(json_t *j, const char *s) {
  json_char(j, '"');
  while (*s) {
    // The characters that stand for themselves are copied in one go.
    size_t plain = 0;
    while (s[plain] >= 32 && s[plain] <= 126 && s[plain] != '"' && s[plain] != '\\') plain++;
    json_put(j, s, plain);
    s += plain;
    if (!*s) break;
    unsigned char c = (unsigned char)*s++;
    if (c == '"' || c == '\\') json_format(j, "\\%c", c);
    else json_format(j, "\\u%04x", c);
  }
  json_char(j, '"');
}

/** The comma and the name before a value. `name` is NULL inside an array. */
static inline void json_key(json_t *j, const char *name) {
  if (j->comma) json_char(j, ',');
  j->comma = true;
  if (name) { json_string(j, name); json_char(j, ':'); }
}

static inline void json_open(json_t *j, const char *name, char bracket) { json_key(j, name); json_char(j, bracket); j->comma = false; }
static inline void json_close(json_t *j, char bracket) { json_char(j, bracket); j->comma = true; }
static inline void json_str(json_t *j, const char *name, const char *v) { json_key(j, name); json_string(j, v); }
static inline void json_int(json_t *j, const char *name, long long v) { json_key(j, name); json_format(j, "%lld", v); }
static inline void json_num(json_t *j, const char *name, double v, int decimals) { json_key(j, name); json_format(j, "%.*f", decimals, v); }
static inline void json_bool(json_t *j, const char *name, bool v) { json_key(j, name); json_text(j, v ? "true" : "false"); }
static inline void json_null(json_t *j, const char *name) { json_key(j, name); json_text(j, "null"); }
