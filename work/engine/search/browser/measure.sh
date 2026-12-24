# measure.sh [FOLDER=dist]: builds the web app of the browser branch for the measurement into $B/dist: the search field says in data-for which text its results are for.
B=$(cd "$(dirname "$0")" && pwd); cd /home/jannikh/.t3/worktrees/openwebmap/engine-search-browser
F=apps/web/src/search/PlaceInput.tsx; OUT=$B/${1:-dist}; cp $F $B/log/PlaceInput.tsx
sed -i 's|<div className="place-input-field" ref={fieldRef}>|<div className="place-input-field" ref={fieldRef} data-for={resultsFor.current}>|' $F
pnpm --filter @openwebmap/web build > $B/log/build.txt 2>&1; code=$?; cp $B/log/PlaceInput.tsx $F
rm -rf $OUT; cp -r apps/web/dist $OUT; exit $code
