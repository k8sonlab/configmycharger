# Build from the top of the repository: the protocol code is shared with the ESP32 bridge.
#   docker build -f bridge-linux/Dockerfile -t bridge-my-charger .
FROM ubuntu:24.04 AS build
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev libmosquitto-dev
WORKDIR /src
COPY esp32/main/core core
COPY bridge-linux/src src
ARG VERSION=0.1.0
RUN gcc -std=gnu11 -O2 -Wall -Wextra -Werror -DVERSION="\"$VERSION\"" -I core -I src \
    core/charger.c core/bridge.c src/main.c src/mqtt.c src/hidraw.c -lmosquitto -lm -o /bridge-my-charger

FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends libmosquitto1 ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /bridge-my-charger /usr/local/bin/bridge-my-charger
ENTRYPOINT ["bridge-my-charger"]
