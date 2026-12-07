// LD_PRELOAD shim for the Desktop Head Unit (dhu.sh): its certificate has expired, so the DHU
// sees a wall clock that starts at OWM_DHU_EPOCH (default 2025-07-01) and runs on from there.
// Only CLOCK_REALTIME is shifted; monotonic clocks stay as they are.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdlib.h>
#include <sys/time.h>
#include <time.h>

static int (*real_clock_gettime)(clockid_t, struct timespec *);
static int (*real_gettimeofday)(struct timeval *, void *);

static long shift(void) {
  static long s = -1;
  if (s < 0) {
    if (!real_clock_gettime) real_clock_gettime = dlsym(RTLD_NEXT, "clock_gettime");
    const char *e = getenv("OWM_DHU_EPOCH");
    long epoch = e ? atol(e) : 1751328000L; // 2025-07-01T00:00:00Z
    struct timespec now;
    real_clock_gettime(CLOCK_REALTIME, &now);
    s = now.tv_sec > epoch ? now.tv_sec - epoch : 0;
  }
  return s;
}

int clock_gettime(clockid_t id, struct timespec *ts) {
  if (!real_clock_gettime) real_clock_gettime = dlsym(RTLD_NEXT, "clock_gettime");
  int r = real_clock_gettime(id, ts);
  if (r == 0 && (id == CLOCK_REALTIME || id == CLOCK_REALTIME_COARSE)) ts->tv_sec -= shift();
  return r;
}

int gettimeofday(struct timeval *tv, void *tz) {
  if (!real_gettimeofday) real_gettimeofday = dlsym(RTLD_NEXT, "gettimeofday");
  int r = real_gettimeofday(tv, tz);
  if (r == 0) tv->tv_sec -= shift();
  return r;
}

time_t time(time_t *out) {
  struct timespec ts;
  clock_gettime(CLOCK_REALTIME, &ts);
  if (out) *out = ts.tv_sec;
  return ts.tv_sec;
}
