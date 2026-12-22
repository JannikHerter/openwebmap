// remote-build.sh bundles the road shields' builder into apps/web/scripts at every run
// (bundle-shield-builder.ts). The tests run it many times and in several files at once, where
// one run could rewrite the bundle while another one's tar reads it ("file changed as we read
// it"). A `node` first on PATH with this body bundles only when the bundle is older than its
// source, one run at a time: in a fresh checkout, as CI's, once. It doesn't look at what the
// source imports, so only CI is sure to bundle a change there. Anything else is the real node.
export const NODE_BUNDLES_ONCE = `
if [[ $* == scripts/bundle-shield-builder.ts ]]; then
  bundle=scripts/build-shield-tiles.bundle.mjs
  exec {lock}<"$1" && flock "$lock" || exit 1
  [[ $bundle -nt $1 && $bundle -nt scripts/build-shield-tiles.ts ]] && exit 0
fi
exec "${process.execPath}" "$@"
`;
