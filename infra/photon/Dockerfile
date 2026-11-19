# Photon geocoder (https://github.com/komoot/photon), run from the official release jar.
FROM eclipse-temurin:21-jre-noble

ARG PHOTON_VERSION=1.3.0
RUN apt-get update && apt-get install -y --no-install-recommends zstd curl \
  && rm -rf /var/lib/apt/lists/* \
  && curl -fsSL -o /opt/photon.jar \
     "https://github.com/komoot/photon/releases/download/${PHOTON_VERSION}/photon-${PHOTON_VERSION}.jar"

WORKDIR /photon
EXPOSE 2322
ENV JAVA_OPTS="-Xmx4g"
ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -jar /opt/photon.jar \"$@\"", "photon"]
CMD ["serve", "-data-dir", "/photon", "-listen-ip", "0.0.0.0", "-cors-any"]
