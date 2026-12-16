# Build Vylk release packages and downloadable binaries.

# Bun minifies and precompresses the web assets during build.py; it stays in this stage.
FROM --platform=$BUILDPLATFORM oven/bun:1.4.5-alpine AS bun

FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS base

ARG TARGETOS=linux
ARG TARGETARCH
ARG VERSION
ARG GIT_SHA=unknown

WORKDIR /build
COPY go.mod go.sum ./
RUN go mod download
COPY . .

RUN apk add --no-cache python3 libstdc++ libgcc
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun

FROM base AS cross

RUN VERSION="${VERSION}" python3 build.py --all --output-dir /release

FROM scratch AS downloads

COPY --from=cross /release/vylk-*-macos-amd64.zip /macos-amd64.zip
COPY --from=cross /release/vylk-*-macos-arm64.zip /macos-arm64.zip
COPY --from=cross /release/vylk_windows_amd64_*.exe /windows-amd64.exe
COPY --from=cross /release/vylk-*-windows-amd64.zip /windows-amd64.zip
COPY --from=cross /release/vylk_linux_amd64_* /linux-amd64
COPY --from=cross /release/vylk_linux_arm64_* /linux-arm64
