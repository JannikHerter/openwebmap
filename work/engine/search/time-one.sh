P=$1; PACK=$2
for u in '/api?q=Rue%20de%20Luxembourg%20Esch&lon=6.13&lat=49.61&zoom=14&limit=8' '/api?q=haupt&lon=6.13&lat=49.61&zoom=14&limit=8' '/api?q=l&lon=6.13&lat=49.61&zoom=14&limit=8' '/reverse?lon=6.13&lat=49.61&limit=2'; do $P ask --pack $PACK "$u" | tail -1 | cut -c1-260; done
