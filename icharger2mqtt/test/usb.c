// Stands in for hidraw.c in tests/icharger2mqtt.test.ts: the reports go over a local TCP connection to a fake charger.
#include <arpa/inet.h>
#include <poll.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>
#include "usb.h"

static int fd = -1;
static bool gone;

static bool receive(void *ctx, uint8_t *report, int timeout_ms) {
  (void)ctx;
  struct pollfd p = { .fd = fd, .events = POLLIN };
  if (gone || poll(&p, 1, timeout_ms) <= 0) return false;
  if (recv(fd, report, IC_REPORT_SIZE, MSG_WAITALL) == IC_REPORT_SIZE) return true;
  gone = true;
  return false;
}
static bool send_report(void *ctx, const uint8_t *report) { (void)ctx; return send(fd, report, IC_REPORT_SIZE, MSG_NOSIGNAL) == IC_REPORT_SIZE; }
static void drain(void *ctx) { (void)ctx; }
static uint32_t now(void *ctx) {
  (void)ctx;
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (uint32_t)(t.tv_sec * 1000 + t.tv_nsec / 1000000);
}
static void pause_ms(void *ctx, int ms) { (void)ctx; usleep((useconds_t)ms * 1000); }

bool usb_link_open(chg_link_t *link) {
  static bool once;
  if (once) return false; // unplugged for good
  struct sockaddr_in a = { .sin_family = AF_INET, .sin_port = htons((uint16_t)atoi(getenv("FAKE_CHARGER_PORT"))), .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
  fd = socket(AF_INET, SOCK_STREAM, 0);
  if (connect(fd, (struct sockaddr *)&a, sizeof a)) return false;
  once = true;
  *link = (chg_link_t){ send_report, receive, drain, now, pause_ms, NULL };
  return true;
}
bool usb_link_gone(void) {
  struct pollfd p = { .fd = fd, .events = POLLIN };
  char c;
  if (fd >= 0 && poll(&p, 1, 0) > 0 && recv(fd, &c, 1, MSG_PEEK) <= 0) gone = true;
  return gone;
}
void usb_link_close(void) { if (fd >= 0) close(fd); fd = -1; }
