// slow <directory with the real files> <mountpoint> -f: the same files, each read takes as long as on the server's disk.
//   OWM_READ_US   microseconds per read (default 260); reads at the same time don't slow each other down, up to
//   OWM_READERS   that many at once (default 32)
// /reads in the mountpoint tells how many reads there were, their bytes and the most at once, per file, and starts again at 0.
#define FUSE_USE_VERSION 312
#include <fuse.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <semaphore.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
static char root[4096]; static long delay_ns; static sem_t slots;
static struct { char name[256]; int fd; atomic_long reads, bytes; } files[32]; static int count; static atomic_long now, most;
static int find(const char* p) { for (int i = 0; i < count; ++i) if (!strcmp(files[i].name, p + 1)) return i; return -1; }
static int attr(const char* p, struct stat* s, struct fuse_file_info* f) {
  (void)f; memset(s, 0, sizeof *s);
  if (!strcmp(p, "/")) { s->st_mode = S_IFDIR | 0755; s->st_nlink = 2; return 0; }
  if (!strcmp(p, "/reads")) { s->st_mode = S_IFREG | 0444; s->st_nlink = 1; s->st_size = 4096; return 0; }
  int i = find(p); return i < 0 ? -ENOENT : fstat(files[i].fd, s) ? -errno : 0;
}
static int list(const char* p, void* b, fuse_fill_dir_t fill, off_t o, struct fuse_file_info* f, enum fuse_readdir_flags g) {
  (void)p; (void)o; (void)f; (void)g; for (int i = 0; i < count; ++i) fill(b, files[i].name, 0, 0, 0); return 0; }
static int open_(const char* p, struct fuse_file_info* f) {
  if (!strcmp(p, "/reads")) { f->direct_io = 1; f->fh = 1000; return 0; }
  int i = find(p); if (i < 0) return -ENOENT; f->fh = i; f->keep_cache = 1; return 0; }
static int read_(const char* p, char* b, size_t n, off_t o, struct fuse_file_info* f) {
  (void)p;
  if (f->fh == 1000) { if (o) return 0; int at = snprintf(b, n, "most %ld", atomic_exchange(&most, 0)); for (int i = 0; i < count; ++i) { long r = atomic_exchange(&files[i].reads, 0), y = atomic_exchange(&files[i].bytes, 0); if (r) at += snprintf(b + at, n - at, " %s %ld %ld", files[i].name, r, y); } at += snprintf(b + at, n - at, "\n"); return at; }
  static __thread int set; if (!set) { prctl(PR_SET_TIMERSLACK, 1); set = 1; }
  struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); t.tv_nsec += delay_ns; if (t.tv_nsec >= 1000000000) { t.tv_nsec -= 1000000000; ++t.tv_sec; }
  long at = atomic_fetch_add(&now, 1) + 1, old = most; while (at > old && !atomic_compare_exchange_weak(&most, &old, at)) {}
  sem_wait(&slots); ssize_t r = pread(files[f->fh].fd, b, n, o); clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &t, 0); sem_post(&slots); atomic_fetch_sub(&now, 1);
  ++files[f->fh].reads; files[f->fh].bytes += r; return r < 0 ? -errno : r;
}
static void* init(struct fuse_conn_info* c, struct fuse_config* k) { c->max_background = 128; if (getenv("OWM_READ_AHEAD_KB")) c->max_readahead = 1024 * atoi(getenv("OWM_READ_AHEAD_KB")); c->congestion_threshold = 128; k->kernel_cache = 1; k->attr_timeout = k->entry_timeout = 1e6; return 0; }
int main(int n, char** a) {
  if (n < 3 || !realpath(a[1], root)) return 2;
  delay_ns = 1000L * atol(getenv("OWM_READ_US") ? getenv("OWM_READ_US") : "260"); sem_init(&slots, 0, atoi(getenv("OWM_READERS") ? getenv("OWM_READERS") : "32"));
  DIR* d = opendir(root); struct dirent* e; while ((e = readdir(d)) && count < 32) { if (e->d_name[0] == '.') continue; char p[8192]; snprintf(p, sizeof p, "%s/%s", root, e->d_name); int fd = open(p, O_RDONLY); if (fd < 0) { perror(p); return 1; } strncpy(files[count].name, e->d_name, 255); files[count++].fd = fd; }
  static const struct fuse_operations ops = {.getattr = attr, .readdir = list, .open = open_, .read = read_, .init = init};
  a[1] = a[0]; return fuse_main(n - 1, a + 1, &ops, 0);
}
