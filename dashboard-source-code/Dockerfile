# ─── Stage 1: Build the React app ────────────────────────────────────────────
# Use Node 24 Alpine to build the React/Vite app
FROM node:24-alpine AS builder

WORKDIR /app

# Copy package files first for layer caching
COPY package*.json ./

# Install all dependencies including devDependencies
# We need vite and tailwindcss etc to build the app
RUN npm ci

# Copy the rest of the source code
COPY . .

# Build-time backend base URL for Vite (baked into the static bundle).
# This is provided via docker-compose build args.
ARG VITE_APP_BASE_URL
ENV VITE_APP_BASE_URL=$VITE_APP_BASE_URL

# Build the React app for production
# This creates the dist/ folder with optimised static files
RUN npm run build

# ─── Stage 2: Serve with nginx ───────────────────────────────────────────────
# Use lightweight nginx alpine to serve the built static files
# The final image only contains nginx + built files — not Node or node_modules
# This keeps the production image small and secure
FROM nginx:alpine

# Copy the built React app from the builder stage
COPY --from=builder /app/dist /usr/share/nginx/html

# Copy our custom nginx configuration
# Required to handle React SPA routing correctly
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Expose port 80 for HTTP traffic
EXPOSE 80

# Start nginx in foreground mode
# daemon off keeps nginx as the main process so Docker can manage it
CMD ["nginx", "-g", "daemon off;"]