#include "update.h"
#include <stdlib.h>
#include <string.h>
#include "esp_app_desc.h"
#include "esp_app_format.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_system.h"
#include "esp_timer.h"

#define BLOCK 4096
#define TRIAL_US (180 * 1000000LL)
// Where the description of a program sits in its file: behind the header of the image and of the first segment.
#define DESC_AT (sizeof(esp_image_header_t) + sizeof(esp_image_segment_header_t))

static const char *TAG = "update";

bool update_possible(void) { return esp_ota_get_next_update_partition(NULL) != NULL; }

/** A whole block, or what is left of the upload. Less than asked for means that it broke off. */
static size_t receive(httpd_req_t *req, char *to, size_t want) {
  size_t got = 0;
  for (int quiet = 0; got < want;) {
    int n = httpd_req_recv(req, to + got, want - got);
    if (n == HTTPD_SOCK_ERR_TIMEOUT && ++quiet < 3) continue;
    if (n <= 0) break;
    quiet = 0;
    got += (size_t)n;
  }
  return got;
}

/** The first block of a program for this bridge, not of a full image or of something else. */
static bool is_bridge(const char *block, size_t length) {
  if (length < DESC_AT + sizeof(esp_app_desc_t) || (uint8_t)block[0] != ESP_IMAGE_HEADER_MAGIC) return false;
  esp_app_desc_t desc;
  memcpy(&desc, block + DESC_AT, sizeof desc);
  return desc.magic_word == ESP_APP_DESC_MAGIC_WORD
    && !strncmp(desc.project_name, esp_app_get_description()->project_name, sizeof desc.project_name);
}

const char *update_receive(httpd_req_t *req, const char *refused) {
  const char *problem = refused;
  const esp_partition_t *slot = esp_ota_get_next_update_partition(NULL);
  if (!problem && !slot) problem = "This board has room for one program only. Flash it once over USB";
  if (!problem && (!req->content_len || req->content_len > slot->size)) problem = "The file does not fit";
  char *block = malloc(BLOCK);
  if (!block) return "Not enough memory";
  esp_ota_handle_t ota = 0;
  bool writing = false;
  for (size_t done = 0; done < req->content_len;) {
    size_t want = req->content_len - done < BLOCK ? req->content_len - done : BLOCK;
    if (receive(req, block, want) != want) {
      problem = "The upload broke off";
      break;
    }
    if (!problem && !done) {
      if (!is_bridge(block, want)) problem = "This is not the update file of the bridge";
      else if (esp_ota_begin(slot, OTA_WITH_SEQUENTIAL_WRITES, &ota) != ESP_OK) problem = "Could not start writing";
      else writing = true;
    }
    if (!problem && esp_ota_write(ota, block, want) != ESP_OK) problem = "Could not write the program";
    done += want;
  }
  free(block);
  if (writing && problem) esp_ota_abort(ota);
  // esp_ota_end() checks the whole program against its checksum.
  else if (writing && esp_ota_end(ota) != ESP_OK) problem = "The file is damaged";
  if (!problem && esp_ota_set_boot_partition(slot) != ESP_OK) problem = "Could not switch to the new program";
  return problem;
}

static bool on_trial(void) {
  esp_ota_img_states_t state;
  return esp_ota_get_state_partition(esp_ota_get_running_partition(), &state) == ESP_OK && state == ESP_OTA_IMG_PENDING_VERIFY;
}

static void give_up(void *unused) {
  if (!on_trial()) return;
  ESP_LOGE(TAG, "The new program was not reached; going back");
  esp_restart(); // the bootloader then starts the one before
}

void update_watch(void) {
  static esp_timer_handle_t timer;
  const esp_timer_create_args_t args = { .callback = give_up, .name = "trial" };
  if (on_trial() && esp_timer_create(&args, &timer) == ESP_OK) esp_timer_start_once(timer, TRIAL_US);
}

void update_confirm(void) {
  if (on_trial()) esp_ota_mark_app_valid_cancel_rollback();
}
