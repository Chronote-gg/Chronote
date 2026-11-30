FROM rust:1.88-bookworm AS davey-native
WORKDIR /native
COPY native/davey ./
RUN npm_package_version=0.1.12 cargo build --locked --release -p snazzah_davey

# Use an official Node.js runtime as a parent image
FROM node:24.22.3-bookworm-slim AS bot

# Install build tools necessary for node-gyp
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-pip \
    make \
    g++ \
    ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g node-gyp

# Set the working directory
WORKDIR /app

# Copy dependency manifests and patches used by postinstall
COPY package*.json ./
COPY yarn.lock ./
COPY patches ./patches
COPY scripts/build-native-davey.mjs ./scripts/build-native-davey.mjs
COPY --from=davey-native /native/target/release/libsnazzah_davey.so /tmp/davey.node
ENV DAVEY_NATIVE_ARTIFACT=/tmp/davey.node

# CPU binaries are bundled; do not download optional CUDA libraries.
ENV ONNXRUNTIME_NODE_INSTALL=skip

# Install dependencies. Package registries can return brief 5xx responses, so
# keep image builds resilient without hiding persistent failures.
RUN for attempt in 1 2 3; do \
      npx yarn install --frozen-lockfile --network-timeout 600000 && exit 0; \
      if [ "$attempt" -eq 3 ]; then exit 1; fi; \
      echo "Dependency installation failed on attempt $attempt. Retrying in 15 seconds."; \
      sleep 15; \
    done

# Copy the rest of the application code
COPY . .

# Build the project
RUN npx yarn build

# Expose the port the app runs on
EXPOSE 3000

# Command to run the application
CMD ["node", "dist/index.js"]

# Both Lambda functions run the same compiled Chronote services as the bot.
FROM node:24.22.3-bookworm-slim AS lambda-runtime
RUN apt-get update && apt-get install -y --no-install-recommends make g++ python3 cmake unzip xz-utils libtool-bin libcurl4-openssl-dev autoconf automake libtool \
    && npm install --prefix /opt/lambda aws-lambda-ric@4.0.2 \
    && rm -rf /var/lib/apt/lists/*
FROM bot AS finish-worker
COPY --from=lambda-runtime /opt/lambda /opt/lambda
ENV LAMBDA_TASK_ROOT=/app
ENTRYPOINT ["/bin/sh", "-c", "export _HANDLER=\"$1\"; exec /usr/local/bin/node /opt/lambda/node_modules/aws-lambda-ric/index.mjs", "bootstrap"]
CMD ["dist/apps/finishWorkers/main.notes"]

FROM bot AS application
