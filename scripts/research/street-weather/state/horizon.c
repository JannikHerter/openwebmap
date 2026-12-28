// For each point and direction: the steepest rise to solid things, and to anything (trees too).
#include <math.h>
#include <stdint.h>
void horizon(const float *dom, const float *solid, int w, int h, const float *px, const float *py, const float *pz,
             long n, int naz, int reach, float *hs, float *ht) {
  for (long i = 0; i < n; i++)
    for (int a = 0; a < naz; a++) {
      float az = a * 6.2831853f / naz, sx = sinf(az), sy = -cosf(az), s = 0, t = 0, z = pz[i];
      for (float d = 2; d < reach; d += d < 40 ? 1 : d * .025f) {
        int c = (int)(px[i] + sx * d), r = (int)(py[i] + sy * d);
        if (c < 0 || r < 0 || c >= w || r >= h) break;
        long j = (long)r * w + c;
        float k = 1 / d, u = (solid[j] - z) * k, v = (dom[j] - z) * k;
        if (u > s) s = u;
        if (v > t) t = v;
      }
      hs[i * naz + a] = s; ht[i * naz + a] = t > s ? t : s;
    }
}

// The same for the hills far away, on a coarse terrain (px, py, reach in its cells, `from` and `to` in metres): steps of 4 %, and what the
// earth's curve hides (with the light's bending: 0.87 of it).
void far(const float *g, int w, int h, float cell, const float *px, const float *py, const float *pz, long n, int naz, float from, float to, float *out) {
  for (long i = 0; i < n; i++)
    for (int a = 0; a < naz; a++) {
      float az = a * 6.2831853f / naz, sx = sinf(az) / cell, sy = -cosf(az) / cell, s = 0;
      for (float d = from; d < to; d *= 1.04f) {
        int c = (int)(px[i] + sx * d), r = (int)(py[i] + sy * d);
        if (c < 0 || r < 0 || c >= w || r >= h) break;
        float u = (g[(long)r * w + c] - d * d * (.87f / 12742000.f) - pz[i]) / d;
        if (u > s) s = u;
      }
      out[i * naz + a] = s;
    }
}
