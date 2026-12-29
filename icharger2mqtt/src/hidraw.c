// The charger as a Linux hidraw device. It is found by its USB numbers in /sys, so replugging it may give it another name.
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include "usb.h"

static int fd = -1;
static bool gone;

static bool is_charger(const char *name) {
  char path[300], line[256], id[32];
  snprintf(path, sizeof path, "/sys/class/hidraw/%s/device/uevent", name);
  FILE *f = fopen(path, "r");
  if (!f) return false;
  snprintf(id, sizeof id, ":%08X:%08X", IC_USB_VENDOR, IC_USB_PRODUCT);
  bool found = false;
  while (!found && fgets(line, sizeof line, f)) found = !strncmp(line, "HID_ID=", 7) && strstr(line, id);
  fclose(f);
  return found;
}

/** The device to open: ICHARGER_DEVICE, or the first charger. */
static bool find(char *out, size_t size) {
  const char *wanted = getenv("ICHARGER_DEVICE");
  if (wanted && *wanted) {
    snprintf(out, size, "%s", wanted);
    return !access(out, F_OK);
  }
  DIR *dir = opendir("/sys/class/hidraw");
  if (!dir) return false;
  bool found = false;
  struct dirent *entry;
  while (!found && (entry = readdir(dir))) {
    if (entry->d_name[0] != '.' && is_charger(entry->d_name)) {
      snprintf(out, size, "/dev/%s", entry->d_name);
      found = true;
    }
  }
  closedir(dir);
  return found;
}

/** A report that is waiting or comes in time. */
static bool link_receive(void *ctx, uint8_t *report, int timeout_ms) {
  (void)ctx;
  if (gone) return false;
  struct pollfd p = { .fd = fd, .events = POLLIN };
  if (poll(&p, 1, timeout_ms) <= 0) return false;
  memset(report, 0, IC_REPORT_SIZE);
  if (!(p.revents & POLLIN) || read(fd, report, IC_REPORT_SIZE) <= 0) {
    gone = true;
    return false;
  }
  return true;
}

static bool link_send(void *ctx, const uint8_t *report) {
  (void)ctx;
  uint8_t numbered[IC_REPORT_SIZE + 1] = { 0 }; // hidraw wants the report number first; the charger has none, so 0
  memcpy(numbered + 1, report, IC_REPORT_SIZE);
  if (gone) return false;
  if (write(fd, numbered, sizeof numbered) == (ssize_t)sizeof numbered) return true;
  if (errno == ENODEV) gone = true;
  return false;
}

static void link_drain(void *ctx) {
  uint8_t report[IC_REPORT_SIZE];
  while (link_receive(ctx, report, 0)) {}
}

static uint32_t link_now(void *ctx) {
  (void)ctx;
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (uint32_t)(t.tv_sec * 1000 + t.tv_nsec / 1000000);
}

static void link_sleep(void *ctx, int ms) {
  (void)ctx;
  struct timespec t = { ms / 1000, (ms % 1000) * 1000000L };
  nanosleep(&t, NULL);
}

bool usb_link_open(chg_link_t *link) {
  static int told; // the last error that was logged, so that it is not repeated every look
  char path[280];
  if (!find(path, sizeof path)) return false;
  fd = open(path, O_RDWR | O_CLOEXEC);
  if (fd < 0) {
    if (errno != told) fprintf(stderr, "Found %s but cannot open it: %s\n", path, strerror(errno));
    told = errno;
    return false;
  }
  told = 0;
  gone = false;
  *link = (chg_link_t){ link_send, link_receive, link_drain, link_now, link_sleep, NULL };
  fprintf(stderr, "Charger opened at %s\n", path);
  return true;
}

bool usb_link_gone(void) {
  // Unplugging is seen at once, also between two requests.
  struct pollfd p = { .fd = fd };
  if (fd >= 0 && poll(&p, 1, 0) > 0 && (p.revents & (POLLHUP | POLLERR))) gone = true;
  return gone;
}

void usb_link_close(void) {
  if (fd >= 0) close(fd);
  fd = -1;
}
