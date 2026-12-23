/*
 * record-reads OUT LIBRARY CMD [ARG...]: runs CMD and writes every path that it and all its
 * children asked the kernel about to OUT. scripts/dev/recorded.ts builds and uses it.
 *
 * How: a seccomp filter stops each system call that takes a path and asks this process, which
 * notes the path and lets the call go on unchanged. The kernel hands the filter down to every
 * child, so static binaries, Go, Rust and shells are seen like Node. No root needed, but the
 * children can't gain rights either (sudo in CMD fails).
 *
 * Asking takes 10 to 20 us, and on a busy machine now and then some ms: a test with thousands of
 * small files ran into its time limit. So LIBRARY, this file built with -DLIBRARY, is loaded
 * into each program (LD_PRELOAD). It notes the path of the most frequent calls itself, in memory
 * shared with this process, and makes the call from one fixed address, the only one the filter
 * lets through. The list doesn't depend on the library: what doesn't go through it (static
 * programs, calls inside the C library, a cleared environment) is stopped as described.
 *
 * One difference for the programs: a signal can end a stopped call with EINTR, also one like
 * stat(), which never ends so otherwise. Only with a handler without SA_RESTART.
 *
 * OUT: NUL-separated records. "r<path>" looked at, "o<path>" opened, "w<path>" made, changed
 * or removed. "s<path>" where a new symbolic link leads. "c<path>" or "c<host>:<port>"
 * connected to, "l…" listened there. "!<reason>":
 * something happened that can't be followed, don't trust the list. The last record is "."
 * (without it the list is cut off). Exit code: CMD's, or 125 when the recorder itself failed.
 */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/limits.h>
#include <linux/seccomp.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdatomic.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/signalfd.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/uio.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#ifndef __x86_64__
#error "record-reads is only written for x86-64"
#endif

/* ---- the records: a set in shared memory, filled by all processes without locks ---- */
#define SLOTS (1u << 19)
#define TEXT (1u << 26)
struct table {
  _Atomic uint32_t used, full; /* bytes of `text`; it was too small */
  _Atomic uint32_t slots[SLOTS]; /* where a record starts, + 1 */
  char text[TEXT];
};
static struct table *table;

/* Adds kind + path. Safe in a signal handler and in a vfork child. */
static void note(char kind, const char *path) {
  uint64_t h = 1469598103934665603u ^ (unsigned char)kind;
  size_t n = 0;
  for (; path[n]; n++) h = (h ^ (unsigned char)path[n]) * 1099511628211u;
  h ^= h >> 32;
  uint32_t mine = 0;
  for (uint32_t i = h, tries = 0; tries < SLOTS; i++, tries++) {
    _Atomic uint32_t *slot = &table->slots[i & (SLOTS - 1)];
    uint32_t at = atomic_load_explicit(slot, memory_order_acquire);
    if (!at) {
      if (!mine) {
        if (atomic_load(&table->used) > TEXT - 2 * PATH_MAX - 64) break;
        mine = atomic_fetch_add(&table->used, n + 2) + 1;
        if (mine + n + 2 > TEXT) break;
        char *to = table->text + mine - 1;
        to[0] = kind;
        memcpy(to + 1, path, n + 1);
      }
      if (atomic_compare_exchange_strong(slot, &at, mine)) return;
    }
    const char *known = table->text + at - 1;
    if (known[0] == kind && !strcmp(known + 1, path)) return; /* (`mine` stays unused) */
  }
  atomic_store(&table->full, 1);
}

/* An address no program uses by itself: the library's system call, the only one let through. */
#define GATE 0x1ed000000000ul
/* After the instruction "syscall", 2 bytes long. */
#define GATE_AFTER (GATE + 2)

#ifdef LIBRARY
/* ---- inside each program ---- */
static long (*gate)(long, long, long, long, long, long, long);

__attribute__((constructor)) static void start(void) {
  const char *file = getenv("RECORD_READS_TABLE");
  if (!file) return;
  int fd = open(file, O_RDWR | O_CLOEXEC);
  if (fd < 0) return;
  void *shared = mmap(NULL, sizeof *table, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  close(fd);
  if (shared == MAP_FAILED) return;
  table = shared;
  /* long gate(a, b, c, d, e, f, nr): r10 = d (C has it in rcx), rax = nr (on the stack); syscall
   * at GATE, so the code before it lies in the bytes in front. */
  static const unsigned char code[] = {
      0x49, 0x89, 0xca,             /* mov r10, rcx */
      0x48, 0x8b, 0x44, 0x24, 0x08, /* mov rax, [rsp+8] */
      0x0f, 0x05,                   /* syscall */
      0xc3,                         /* ret */
  };
  char *page = (char *)GATE - 4096;
  if (mmap(page, 8192, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED_NOREPLACE, -1, 0) != page)
    return;
  memcpy((char *)GATE - 8, code, sizeof code);
  if (mprotect(page, 8192, PROT_READ | PROT_EXEC)) return;
  gate = (long (*)(long, long, long, long, long, long, long))(GATE - 8);
}

static long ordinary(long nr, long a, long b, long c, long d, long e, long f) {
  register long r10 __asm__("r10") = d;
  register long r8 __asm__("r8") = e;
  register long r9 __asm__("r9") = f;
  long result;
  __asm__ volatile("syscall"
                   : "=a"(result)
                   : "a"(nr), "D"(a), "S"(b), "d"(c), "r"(r10), "r"(r8), "r"(r9)
                   : "rcx", "r11", "memory");
  return result;
}

/* Notes a path for a call from the gate. 0: the filter has to stop the call and look itself. */
static int noted(char kind, const char *path) {
  /* a pointer to nowhere has to fail in the kernel, not here: NULL and small numbers occur */
  if (!gate || (uintptr_t)path < 4096) return 0;
  if (!path[0]) return 1; /* about an open file */
  if (path[0] != '/' || strnlen(path, PATH_MAX) == PATH_MAX) return 0;
  note(kind, path);
  return 1;
}
static long call(char kind, const char *path, long nr, long a, long b, long c, long d, long e) {
  return noted(kind, path) ? gate(a, b, c, d, e, 0, nr) : ordinary(nr, a, b, c, d, e, 0);
}
static long result(long value) {
  if (value >= 0) return value;
  errno = -value;
  return -1;
}
#define AT(kind, nr, dir, path, c, d, e) \
  result(call(kind, path, nr, (long)(dir), (long)(path), (long)(c), (long)(d), (long)(e)))

static int open_at(int dir, const char *path, int flags, mode_t mode) {
  char kind = flags & (O_CREAT | O_TRUNC) || (flags & O_ACCMODE) != O_RDONLY ? 'w'
              : flags & O_PATH                                              ? 'r'
                                                                            : 'o';
  return AT(kind, SYS_openat, dir, path, flags, mode, 0);
}
#define MODE()                               \
  mode_t mode = 0;                           \
  if (flags & (O_CREAT | __O_TMPFILE)) {     \
    va_list args;                            \
    va_start(args, flags);                   \
    mode = va_arg(args, mode_t);             \
    va_end(args);                            \
  }
int open(const char *path, int flags, ...) { MODE() return open_at(AT_FDCWD, path, flags, mode); }
int open64(const char *path, int flags, ...) { MODE() return open_at(AT_FDCWD, path, flags, mode); }
int openat(int dir, const char *path, int flags, ...) { MODE() return open_at(dir, path, flags, mode); }
int openat64(int dir, const char *path, int flags, ...) { MODE() return open_at(dir, path, flags, mode); }
int stat(const char *path, struct stat *to) { return AT('r', SYS_newfstatat, AT_FDCWD, path, to, 0, 0); }
int stat64(const char *path, struct stat64 *to) { return AT('r', SYS_newfstatat, AT_FDCWD, path, to, 0, 0); }
int lstat(const char *path, struct stat *to) {
  return AT('r', SYS_newfstatat, AT_FDCWD, path, to, AT_SYMLINK_NOFOLLOW, 0);
}
int lstat64(const char *path, struct stat64 *to) {
  return AT('r', SYS_newfstatat, AT_FDCWD, path, to, AT_SYMLINK_NOFOLLOW, 0);
}
int statx(int dir, const char *path, int flags, unsigned mask, struct statx *to) {
  return AT('r', SYS_statx, dir, path, flags, mask, to);
}
int access(const char *path, int mode) { return AT('r', SYS_faccessat, AT_FDCWD, path, mode, 0, 0); }
ssize_t readlink(const char *path, char *to, size_t size) {
  return AT('r', SYS_readlinkat, AT_FDCWD, path, to, size, 0);
}
int mkdir(const char *path, mode_t mode) { return AT('w', SYS_mkdirat, AT_FDCWD, path, mode, 0, 0); }
int unlink(const char *path) { return AT('w', SYS_unlinkat, AT_FDCWD, path, 0, 0, 0); }
int rmdir(const char *path) { return AT('w', SYS_unlinkat, AT_FDCWD, path, AT_REMOVEDIR, 0, 0); }
int rename(const char *from, const char *to) {
  int both = noted('w', from) && noted('w', to);
  return result(both ? gate((long)from, (long)to, 0, 0, 0, 0, SYS_rename)
                     : ordinary(SYS_rename, (long)from, (long)to, 0, 0, 0, 0));
}
/* libuv, so Node, asks for statx this way. Everything else as in the C library: no frame of its
 * own, for a clone that gives the child another stack. */
__attribute__((used)) static long statx_call(long nr, long dir, long path, long flags, long mask, long to) {
  return result(call('r', (const char *)path, nr, dir, path, flags, mask, to));
}
__attribute__((used)) static long failed(long value) { return result(value); }
__asm__(".globl syscall\n.type syscall, @function\nsyscall:\n"
        "cmp $332, %rdi\n je statx_call\n"
        "mov %rdi, %rax\n mov %rsi, %rdi\n mov %rdx, %rsi\n mov %rcx, %rdx\n"
        "mov %r8, %r10\n mov %r9, %r8\n mov 8(%rsp), %r9\n syscall\n"
        "cmp $-4095, %rax\n jae 1f\n ret\n1: mov %rax, %rdi\n jmp failed\n.size syscall, .-syscall\n");
_Static_assert(SYS_statx == 332, "statx");

#else
/* ---- the process that starts CMD and answers the filter ---- */

/* Linux 6.6: hand the processor straight to the process that waits */
#ifndef SECCOMP_IOCTL_NOTIF_SET_FLAGS
#define SECCOMP_IOCTL_NOTIF_SET_FLAGS SECCOMP_IOW(4, __u64)
#endif

enum { READ = 'r', OPEN = 'o', WRITE = 'w', EXEC = 'x', LINK = 's', CONNECT = 'c', LISTEN = 'l', STOP = '!' };

/* A system call with a path: which argument is the folder it starts from (-1: the working
 * directory), and which the path. Calls with two paths have two lines. */
static const struct call {
  int nr, dir, path, kind;
} CALLS[] = {
    {SYS_open, -1, 0, OPEN},
    {SYS_creat, -1, 0, WRITE},
    {SYS_stat, -1, 0, READ},
    {SYS_lstat, -1, 0, READ},
    {SYS_access, -1, 0, READ},
    {SYS_readlink, -1, 0, READ},
    {SYS_rename, -1, 0, WRITE},
    {SYS_rename, -1, 1, WRITE},
    {SYS_mkdir, -1, 0, WRITE},
    {SYS_rmdir, -1, 0, WRITE},
    {SYS_link, -1, 0, READ},
    {SYS_link, -1, 1, WRITE},
    {SYS_unlink, -1, 0, WRITE},
    {SYS_symlink, -1, 1, WRITE},
    {SYS_chmod, -1, 0, WRITE},
    {SYS_chown, -1, 0, WRITE},
    {SYS_lchown, -1, 0, WRITE},
    {SYS_mknod, -1, 0, WRITE},
    {SYS_utime, -1, 0, WRITE},
    {SYS_utimes, -1, 0, WRITE},
    {SYS_futimesat, 0, 1, WRITE},
    {SYS_renameat, 0, 1, WRITE},
    {SYS_renameat, 2, 3, WRITE},
    {SYS_openat, 0, 1, OPEN},
    {SYS_openat2, 0, 1, OPEN},
    {SYS_newfstatat, 0, 1, READ},
    {SYS_statx, 0, 1, READ},
    {SYS_faccessat, 0, 1, READ},
    {SYS_faccessat2, 0, 1, READ},
    {SYS_readlinkat, 0, 1, READ},
    {SYS_execve, -1, 0, EXEC},
    {SYS_execveat, 0, 1, EXEC},
    {SYS_chdir, -1, 0, READ},
    {SYS_statfs, -1, 0, READ},
    {SYS_getxattr, -1, 0, READ},
    {SYS_lgetxattr, -1, 0, READ},
    {SYS_listxattr, -1, 0, READ},
    {SYS_llistxattr, -1, 0, READ},
    {SYS_setxattr, -1, 0, WRITE},
    {SYS_lsetxattr, -1, 0, WRITE},
    {SYS_removexattr, -1, 0, WRITE},
    {SYS_lremovexattr, -1, 0, WRITE},
    {SYS_inotify_add_watch, -1, 1, READ},
    {SYS_renameat2, 0, 1, WRITE},
    {SYS_renameat2, 2, 3, WRITE},
    {SYS_mkdirat, 0, 1, WRITE},
    {SYS_unlinkat, 0, 1, WRITE},
    {SYS_linkat, 0, 1, READ},
    {SYS_linkat, 2, 3, WRITE},
    {SYS_symlinkat, 1, 2, WRITE},
    {SYS_mknodat, 0, 1, WRITE},
    {SYS_fchmodat, 0, 1, WRITE},
    {452 /* fchmodat2 */, 0, 1, WRITE},
    {SYS_fchownat, 0, 1, WRITE},
    {SYS_utimensat, 0, 1, WRITE},
    {SYS_truncate, -1, 0, WRITE},
    {SYS_connect, -1, 1, CONNECT},
    {SYS_listen, -1, -1, LISTEN},
    /* other ways to reach a file, or to see files under another name: not followed */
    {SYS_name_to_handle_at, -1, -1, STOP},
    {SYS_open_by_handle_at, -1, -1, STOP},
    {SYS_mount, -1, -1, STOP},
    {SYS_open_tree, -1, -1, STOP},
    {SYS_move_mount, -1, -1, STOP},
    {SYS_fsopen, -1, -1, STOP},
    {SYS_pivot_root, -1, -1, STOP},
    {SYS_chroot, -1, -1, STOP},
    {SYS_fanotify_mark, -1, -1, STOP},
    {463 /* setxattrat */, -1, -1, STOP},
    {464 /* getxattrat */, -1, -1, STOP},
    {465 /* listxattrat */, -1, -1, STOP},
    {466 /* removexattrat */, -1, -1, STOP},
    {467 /* open_tree_attr */, -1, -1, STOP},
    {468 /* file_getattr */, -1, -1, STOP},
    {469 /* file_setattr */, -1, -1, STOP},
};
#define N_CALLS (sizeof CALLS / sizeof *CALLS)

static void die(const char *what) {
  fprintf(stderr, "record-reads: %s: %s\n", what, strerror(errno));
  exit(125);
}

static void lost(const char *format, ...) {
  char text[512];
  va_list args;
  va_start(args, format);
  vsnprintf(text, sizeof text, format, args);
  va_end(args);
  note(STOP, text);
}

/* ---- one stopped call ---- */
static int listener;
static const char *library;
static char table_file[PATH_MAX];

/* The string at `at` in the process. 0: the address is invalid (the call will fail too). */
static int read_string(pid_t pid, uint64_t at, char *to, size_t size) {
  size_t have = 0;
  while (have < size) {
    size_t part = 4096 - ((at + have) & 4095); /* never into a page that isn't there */
    if (part > size - have) part = size - have;
    struct iovec local = {to + have, part}, remote = {(void *)(uintptr_t)(at + have), part};
    ssize_t n = process_vm_readv(pid, &local, 1, &remote, 1, 0);
    if (n <= 0) return n < 0 && errno == EFAULT ? 0 : -1;
    if (memchr(to + have, 0, n)) return 1;
    have += n;
  }
  return 0; /* longer than the kernel takes: ENAMETOOLONG */
}

union address {
  struct sockaddr any;
  struct sockaddr_un local;
  struct sockaddr_in in;
  struct sockaddr_in6 in6;
  char end[sizeof(struct sockaddr_un) + 1]; /* stays 0 */
};

static void note_address(char kind, const union address *a) {
  char host[INET6_ADDRSTRLEN], name[sizeof *a + 64];
  if (a->any.sa_family == AF_UNIX) {
    /* a name without a file starts with a 0 */
    const char *text = a->local.sun_path;
    snprintf(name, sizeof name, "%s%s", *text ? "" : "@", *text ? text : text + 1);
  } else if (a->any.sa_family == AF_INET) {
    snprintf(name, sizeof name, "%s:%d", inet_ntop(AF_INET, &a->in.sin_addr, host, sizeof host),
             ntohs(a->in.sin_port));
  } else if (a->any.sa_family == AF_INET6) {
    snprintf(name, sizeof name, "%s:%d", inet_ntop(AF_INET6, &a->in6.sin6_addr, host, sizeof host),
             ntohs(a->in6.sin6_port));
  } else {
    return; /* netlink: the kernel's own */
  }
  note(kind, name);
}

/* The kernel opens the interpreter of a script ("#!/bin/bash") itself, without a call. */
static void note_interpreter(const char *script) {
  char line[256], file[2 * PATH_MAX + 8];
  snprintf(file, sizeof file, "%s", script);
  for (int depth = 0; depth < 5; depth++) { /* (the kernel follows as many) */
    int fd = open(file, O_RDONLY | O_CLOEXEC | O_NONBLOCK);
    ssize_t n = fd < 0 ? 0 : read(fd, line, sizeof line - 1);
    if (fd >= 0) close(fd);
    if (n < 3 || line[0] != '#' || line[1] != '!') return;
    line[n] = 0;
    char *name = line + 2 + strspn(line + 2, " \t");
    name[strcspn(name, " \t\n")] = 0;
    if (name[0] != '/') {
      lost("the interpreter of %.200s", file);
      return;
    }
    note(READ, name);
    snprintf(file, sizeof file, "%s", name);
  }
}

/* After a failed look at a process. If it was killed meanwhile, the call never happens. */
static void unseen(const struct seccomp_notif *req) {
  if (errno == EFAULT) return; /* the call fails too */
  __u64 id = req->id;
  if (ioctl(listener, SECCOMP_IOCTL_NOTIF_ID_VALID, &id) == 0)
    lost("system call %d of process %d, which can't be looked at", req->data.nr, req->pid);
}

static void handle(const struct seccomp_notif *req) {
  if (req->data.arch != AUDIT_ARCH_X86_64 || req->data.nr < 0 || (req->data.nr & 0x40000000)) {
    lost("a program with 32-bit system calls");
    return;
  }
  for (size_t i = 0; i < N_CALLS; i++) {
    const struct call *c = &CALLS[i];
    if (c->nr != req->data.nr) continue;
    if (c->kind == STOP) {
      lost("system call %d", c->nr);
      return;
    }
    if (c->kind == CONNECT) {
      union address to;
      memset(&to, 0, sizeof to);
      size_t size = req->data.args[2] < sizeof to ? req->data.args[2] : sizeof to;
      struct iovec local = {&to, size}, remote = {(void *)(uintptr_t)req->data.args[1], size};
      if (process_vm_readv(req->pid, &local, 1, &remote, 1, 0) < 0) unseen(req);
      else note_address(CONNECT, &to);
      continue;
    }
    if (c->kind == LISTEN) {
      union address own;
      memset(&own, 0, sizeof own);
      socklen_t size = sizeof own;
      /* (O_EXCL: a thread, since Linux 6.9. If this fails, a connection to it counts as foreign.) */
      int process = syscall(SYS_pidfd_open, req->pid, O_EXCL);
      if (process < 0) process = syscall(SYS_pidfd_open, req->pid, 0);
      int copy = process < 0 ? -1 : (int)syscall(SYS_pidfd_getfd, process, (int)req->data.args[0], 0);
      if (copy >= 0 && !getsockname(copy, &own.any, &size)) note_address(LISTEN, &own);
      if (copy >= 0) close(copy);
      if (process >= 0) close(process);
      continue;
    }
    char path[PATH_MAX + 1], full[2 * PATH_MAX + 8], link[64];
    int got = read_string(req->pid, req->data.args[c->path], path, sizeof path);
    if (got < 0) {
      unseen(req);
      continue;
    }
    if (!got || !path[0]) continue; /* "": the call is about an open file */
    int kind = c->kind;
    if (kind == OPEN) {
      uint64_t flags = req->data.args[c->path + 1];
      if (c->nr == SYS_openat2) {
        struct iovec local = {&flags, 8}, remote = {(void *)(uintptr_t)flags, 8};
        if (process_vm_readv(req->pid, &local, 1, &remote, 1, 0) != 8) {
          unseen(req);
          continue;
        }
      }
      if (flags & (O_CREAT | O_TRUNC) || (flags & O_ACCMODE) != O_RDONLY) kind = WRITE;
      else if (flags & O_PATH) kind = READ;
    }
    size_t n = 0;
    if (path[0] != '/') {
      int fd = c->dir < 0 ? AT_FDCWD : (int)req->data.args[c->dir];
      if (fd == AT_FDCWD) snprintf(link, sizeof link, "/proc/%d/cwd", req->pid);
      else snprintf(link, sizeof link, "/proc/%d/fd/%d", req->pid, fd);
      ssize_t len = readlink(link, full, PATH_MAX);
      if (len < 0) {
        __u64 id = req->id;
        if (ioctl(listener, SECCOMP_IOCTL_NOTIF_ID_VALID, &id) == 0 && errno != ENOENT)
          lost("can't find the folder of %.200s", path);
        continue;
      }
      n += len;
      full[n++] = '/';
    }
    strcpy(full + n, path);
    if (!strcmp(full, library) || !strcmp(full, table_file)) continue;
    note(kind == EXEC ? READ : kind, full);
    if (kind == EXEC) note_interpreter(full);
    if (c->nr == SYS_symlink || c->nr == SYS_symlinkat) {
      got = read_string(req->pid, req->data.args[0], path, sizeof path);
      if (got < 0) unseen(req);
      if (got < 1) continue;
      char target[3 * PATH_MAX + 16];
      int folder = path[0] == '/' ? 0 : strrchr(full, '/') + 1 - full;
      snprintf(target, sizeof target, "%.*s%s", folder, full, path);
      note(LINK, target);
    }
  }
}

/* ---- setting it up ---- */
static int install(void) {
  /* Decides by the call's number alone where it can: the kernel then remembers to let those
   * through without running this at all. */
  struct sock_filter code[N_CALLS + 16];
  const size_t gate = 7 + N_CALLS; /* where the calls with a path go */
  size_t n = 0;
#define ADD(...) code[n] = (struct sock_filter)__VA_ARGS__, n++
  ADD(BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)));
  ADD(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_X86_64, 0, gate + 5 - n - 1));
  ADD(BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)));
  ADD(BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000, gate + 5 - n - 1, 0));
  for (size_t i = 0; i < N_CALLS; i++)
    ADD(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, CALLS[i].nr, gate - n - 1, 0));
  /* files read past the filter: "not there", as in containers. Node, the only one to ask, does without */
  ADD(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_io_uring_setup, 0, 1));
  ADD(BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | ENOSYS));
  ADD(BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW));
  /* the library's calls are noted already */
  ADD(BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, instruction_pointer)));
  ADD(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (uint32_t)GATE_AFTER, 0, 3));
  ADD(BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, instruction_pointer) + 4));
  ADD(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, GATE_AFTER >> 32, 0, 1));
  ADD(BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW));
  ADD(BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_USER_NOTIF));
  _Static_assert(N_CALLS < 230, "jumps reach 255 instructions");
  struct sock_fprog program = {n, code};
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0)) die("no_new_privs");
  int fd = syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_NEW_LISTENER, &program);
  if (fd < 0) die("seccomp");
  return fd;
}

int main(int argc, char **argv) {
  if (argc < 4) {
    fprintf(stderr, "usage: record-reads OUT LIBRARY CMD [ARG...]\n");
    return 125;
  }
  library = argv[2];
  if (snprintf(table_file, sizeof table_file, "%s.table", argv[1]) >= (int)sizeof table_file) die("OUT");
  int shared = open(table_file, O_RDWR | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
  if (shared < 0 || ftruncate(shared, sizeof *table)) die(table_file);
  table = mmap(NULL, sizeof *table, PROT_READ | PROT_WRITE, MAP_SHARED, shared, 0);
  if (table == MAP_FAILED) die("mmap");
  int pair[2];
  if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, pair)) die("socketpair");
  char space[CMSG_SPACE(sizeof(int))] = {0}, byte = 0;
  struct iovec io = {&byte, 1};
  struct msghdr message = {.msg_iov = &io, .msg_iovlen = 1, .msg_control = space, .msg_controllen = sizeof space};
  /* Processes whose parent has ended become children of this one, not of init: where Yama is on
   * (ptrace_scope 1, as on Arch, Manjaro, Ubuntu) only a process's ancestors may look at it. */
  signal(SIGCHLD, SIG_DFL); /* (ignored, it would take the exit codes away) */
  if (prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0)) die("subreaper");
  pid_t child = fork();
  if (child < 0) die("fork");
  if (!child) {
    int fd = install();
    struct cmsghdr *c = CMSG_FIRSTHDR(&message);
    c->cmsg_level = SOL_SOCKET;
    c->cmsg_type = SCM_RIGHTS;
    c->cmsg_len = CMSG_LEN(sizeof(int));
    memcpy(CMSG_DATA(c), &fd, sizeof fd);
    if (sendmsg(pair[1], &message, 0) != 1) _exit(125);
    close(fd);
    if (*library) {
      setenv("RECORD_READS_TABLE", table_file, 1);
      const char *others = getenv("LD_PRELOAD");
      char all[PATH_MAX + 1024];
      snprintf(all, sizeof all, "%s%s%s", library, others ? ":" : "", others ? others : "");
      setenv("LD_PRELOAD", all, 1);
    }
    execvp(argv[3], argv + 3);
    fprintf(stderr, "record-reads: %s: %s\n", argv[3], strerror(errno));
    _exit(127);
  }
  close(pair[1]);
  if (recvmsg(pair[0], &message, MSG_CMSG_CLOEXEC) != 1) die("no listener");
  memcpy(&listener, CMSG_DATA(CMSG_FIRSTHDR(&message)), sizeof listener);
  close(pair[0]);
  ioctl(listener, SECCOMP_IOCTL_NOTIF_SET_FLAGS, SECCOMP_USER_NOTIF_FD_SYNC_WAKE_UP);
  /* Ctrl+C reaches the whole group: stay until the children are gone */
  signal(SIGINT, SIG_IGN);

  struct seccomp_notif_sizes sizes;
  if (syscall(SYS_seccomp, SECCOMP_GET_NOTIF_SIZES, 0, &sizes)) die("sizes");
  struct seccomp_notif *req = calloc(1, sizes.seccomp_notif + sizeof *req);
  struct seccomp_notif_resp *resp = calloc(1, sizes.seccomp_notif_resp + sizeof *resp);
  int status = 0, ended = 0;
  long count = 0;
  time_t end = 0;
  /* (only from here on: CMD must not start with a blocked signal) */
  sigset_t children;
  sigemptyset(&children);
  sigaddset(&children, SIGCHLD);
  sigprocmask(SIG_BLOCK, &children, NULL);
  int exited = signalfd(-1, &children, SFD_NONBLOCK | SFD_CLOEXEC);
  if (exited < 0) die("signalfd");
  for (int look = 1;;) { /* (one may have ended before the signal was blocked) */
    if (look) {
      struct signalfd_siginfo info;
      while (read(exited, &info, sizeof info) > 0) {}
      int one;
      for (pid_t pid; (pid = waitpid(-1, &one, WNOHANG)) > 0;)
        if (!ended && pid == child) /* (later its number can be another's) */
          status = one, ended = 1, end = time(NULL);
    }
    struct pollfd p[] = {{listener, POLLIN, 0}, {exited, POLLIN, 0}};
    if (poll(p, 2, ended ? 1000 : -1) < 0 && errno != EINTR) die("poll");
    look = p[1].revents != 0;
    if (p[0].revents & POLLIN) {
      memset(req, 0, sizes.seccomp_notif);
      if (ioctl(listener, SECCOMP_IOCTL_NOTIF_RECV, req)) {
        if (errno == ENOENT || errno == EINTR) continue; /* killed meanwhile */
        die("receive");
      }
      count++;
      handle(req);
      resp->id = req->id;
      resp->val = 0;
      resp->error = 0;
      resp->flags = SECCOMP_USER_NOTIF_FLAG_CONTINUE;
      if (ioctl(listener, SECCOMP_IOCTL_NOTIF_SEND, resp) && errno != ENOENT) die("answer");
    } else if (p[0].revents & (POLLHUP | POLLERR)) {
      break; /* nobody is left */
    } else if (ended && time(NULL) - end > 10) {
      lost("processes that outlive the command");
      break;
    }
  }
  if (!ended) waitpid(child, &status, 0);
  unlink(table_file);
  FILE *out = fopen(argv[1], "we");
  if (!out) die(argv[1]);
  size_t records = 0;
  if (table->full) fwrite("!too many files", 1, 16, out);
  for (uint32_t i = 0; i < SLOTS; i++) {
    if (!table->slots[i]) continue;
    const char *record = table->text + table->slots[i] - 1;
    fwrite(record, 1, strlen(record) + 1, out);
    records++;
  }
  fwrite(".", 1, 2, out);
  if (fclose(out)) die("write");
  if (getenv("RECORD_READS_STATS"))
    fprintf(stderr, "record-reads: %ld calls stopped, %zu records\n", count, records);
  if (WIFSIGNALED(status)) return 128 + WTERMSIG(status);
  return WEXITSTATUS(status);
}
#endif
