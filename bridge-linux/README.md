# Bridge My Charger for Linux

Reads an iCharger over USB and publishes what it reads to your MQTT server, from a Docker container on a Linux computer
such as a Raspberry Pi. It is the [ESP32 bridge](../esp32/README.md) without the board: the same code reads the
charger, so the [topics and messages](../esp32/README.md#topics) are the same and either one can take the other's place.

By itself the only thing it writes is which memory is selected, which is needed to read one. With `COMMANDS=1` it takes
the same [MQTT commands](../esp32/README.md#commands) as the ESP32 bridge: stop and clear a channel, read the memories,
change the interval and restart. It cannot start a charge or change a setting.

**Not tried on a charger yet.** DX8, DX12, DX6 and S6 are read in full; another model only gives its live values.
An S6 has one channel, so nothing is published under `ch/2/`.

## What you need
- Linux with Docker. Docker on macOS or Windows cannot pass the charger's USB into a container.
- The charger on the computer's USB port, and an MQTT server.
- Not the web editor or another program talking to the charger over USB at the same time.

## Start
From this folder:

    grep hidraw /proc/devices     # note the number
    cp .env.example .env          # set MQTT_URL and HIDRAW_MAJOR in it
    docker compose up -d --build
    docker compose logs -f

`docker compose logs` should show `Connected to the MQTT server` and, with the charger plugged in,
`Charger opened at /dev/hidrawN`. To watch what arrives:

    mosquitto_sub -h 192.168.1.10 -t 'icharger/#' -v

## Settings
| Variable | Default | |
|---|---|---|
| `MQTT_URL` | none, needed | `mqtt://host:1883`, or `mqtts://host:8883` for TLS |
| `MQTT_USER`, `MQTT_PASSWORD` | none | |
| `MQTT_PREFIX` | `icharger` | first part of every topic; give each charger its own |
| `MQTT_CA` | the public ones | path in the container of a private certificate authority (PEM; add it under `volumes` in `compose.yaml`) |
| `POLL_SECONDS` | `2` | how often the channels are read |
| `AUTO_READ` | `0` | `1` reads the memories when a charger is plugged in and idle |
| `COMMANDS` | `0` | `1` takes commands on `PREFIX/cmd/...`; anyone who can publish to your server can then send them |
| `ICHARGER_DEVICE` | the first charger | a certain device, such as `/dev/hidraw2` |

One container reads one charger. For a second one, run another with its own `ICHARGER_DEVICE` and `MQTT_PREFIX`.

## Reading the memories
Reading selects each memory on the charger in turn. That most likely froze one DX8 whose screen was in use, so it
happens only when you ask:

    docker compose kill -s USR1

Both channels must be ready (an S6 has one), and reading stops when one is started, or when the container is stopped. The result is on
the `events` topic.

## Differences from the ESP32 bridge
- An interval set by `cmd/interval` lasts until the container restarts. `cmd/restart` ends the program, and Docker starts
  it again.
- `bridge` has only `version` and `uptime_s`.
- Stopping the container marks the channels `offline` and `status` `offline`.
- There is no setup page: everything is set with the variables above.

## Without Docker
With `gcc` and the libmosquitto headers (Debian and Raspberry Pi OS: `libmosquitto-dev`), from the top of the repository:

    gcc -std=gnu11 -O2 -I esp32/main/core -I bridge-linux/src esp32/main/core/charger.c esp32/main/core/bridge.c \
      bridge-linux/src/main.c bridge-linux/src/mqtt.c bridge-linux/src/hidraw.c -lmosquitto -lm -o bridge-my-charger
    sudo MQTT_URL=mqtt://192.168.1.10 ./bridge-my-charger

`sudo` is needed to open the charger, unless a udev rule gives your user access.
