// keep <hot file> <cold file> <random|normal>: reads 60 MB of the hot file over and over by its mapping, and the cold file once,
// with less memory than both need. Does the hot file stay in memory?
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>
#include <sys/utsname.h>
volatile long sum;
int main(int, char** a) {
  size_t hot = 60 << 20, cold; int f = open(a[1], O_RDONLY), g = open(a[2], O_RDONLY); struct stat s; fstat(g, &s); cold = s.st_size;
  posix_fadvise(f, 0, 0, POSIX_FADV_DONTNEED); posix_fadvise(g, 0, 0, POSIX_FADV_DONTNEED);
  char* h = (char*)mmap(0, hot, PROT_READ, MAP_SHARED, f, 0); char* c = (char*)mmap(0, cold, PROT_READ, MAP_SHARED, g, 0);
  if (!strcmp(a[3], "random")) madvise(h, hot, MADV_RANDOM);
  size_t pages = hot / 4096; for (size_t p = 0; p < pages; ++p) sum += h[p * 4096];
  rusage r0, r1; getrusage(RUSAGE_SELF, &r0); size_t rounds = 0;
  // per 1 MB of the cold file, 3 MB of the hot one: every hot page is read again after 20 MB of cold ones
  size_t at = 0; for (size_t p = 0; p < cold; p += 4096) { sum += c[p]; for (int i = 0; i < 3; ++i) { sum += h[at * 4096]; if (++at == pages) { at = 0; ++rounds; } } }
  getrusage(RUSAGE_SELF, &r1); std::vector<unsigned char> in(pages); mincore(h, hot, in.data()); size_t n = 0; for (auto x : in) n += x & 1;
  utsname u; uname(&u); printf("%s %s: hot pages read %zu times each, %.0f %% of them in memory at the end, major faults %ld\n", u.release, a[3], rounds, 100. * n / pages, r1.ru_majflt - r0.ru_majflt);
}
