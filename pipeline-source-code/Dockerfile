# Use Node 24 Alpine — lightweight production image
# Alpine is used over full Ubuntu/Debian to minimize image size
FROM node:24-alpine

# Install build tools required for better-sqlite3
# better-sqlite3 is a native Node addon that compiles C++ during npm install
# python3, make, and g++ are required for this compilation
# Without these the npm install will fail silently or throw build errors
RUN apk add --no-cache python3 make g++

# Set working directory inside the container
WORKDIR /app

# Copy package files first — before source code
# This is a Docker layer caching optimisation
# If package.json hasn't changed Docker reuses the cached node_modules layer
# and only rebuilds when dependencies actually change
COPY package*.json ./

# Install production dependencies only
# --omit=dev excludes devDependencies (nodemon etc) from production image
RUN npm ci --omit=dev

# Copy the rest of the source code
# This happens after npm install so changing source code
# doesn't invalidate the node_modules cache layer
COPY . .

# Expose the Express API port
# This documents which port the container listens on
# The actual port mapping is defined in docker-compose.yml
EXPOSE 3001

# Start the server
CMD ["node", "server.js"]