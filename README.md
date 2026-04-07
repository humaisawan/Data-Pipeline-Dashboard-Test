## Trace Energy — Data Pipeline + Dashboard (Backend Developer Assessment)

This repository contains:

- **A production-style data pipeline** that polls smart **device telemetry** and **meter readings** every **5 minutes** (on the clock boundary) and stores results in **SQLite** as timeseries rows.
- **A dashboard** (React + nginx) that displays:
  - **Summary cards** for the latest polling round (successful / total devices and meters)
  - **Historical charts** for a selected device or meter (raw sparse bars + interpolated line at 5‑minute granularity)

Everything is designed to run unattended for days using **Docker Compose**.

---

## How to run (Docker — recommended for assessors)

### Prerequisites
- Docker Desktop (or Docker Engine) installed
- Docker Compose available (`docker compose version`)

### Start the full system
From the repository root:

```bash
docker compose up --build
```

This starts three services:
- **`redis`**: broker for BullMQ queues + schedules
- **`pipeline`**: Node/Express API + BullMQ scheduler + workers
- **`dashboard`**: nginx serving the built React app

### Open the dashboard
- **Dashboard UI**: `http://localhost`
- **Backend API**: `http://localhost:3001`

### What you should see
- **Within ~30 seconds**: the dashboard summary cards should load (even if the pipeline hasn’t polled yet, it returns safe defaults).
- **On the next 5-minute boundary** (`:00`, `:05`, `:10`, ...): the pipeline enqueues jobs for all devices and meters and begins writing rows to SQLite.

### Stop the system

```bash
docker compose down
```

If you want to also remove Redis data:

```bash
docker compose down -v
```

---

## Data storage (SQLite)

- The SQLite database used at runtime is mounted from the host folder:
  - **Host path**: `./data/asset-register.sqlite3`
  - **Container path** (pipeline): `/data/asset-register.sqlite3`

Important:
- SQLite is run in **WAL mode**, which creates companion files:
  - `asset-register.sqlite3-wal`
  - `asset-register.sqlite3-shm`
- That is why the compose file mounts the **entire `./data` directory**, not just a single `.sqlite3` file.

The pipeline extends the provided schema with two new timeseries tables:
- `device_telemetry`
- `meter_reading`

Each polling attempt writes **one row** per device / meter per 5-minute slot with `status`:
- `success`: API returned valid data (payload stored)
- `missing`: API responded but indicated no data available for this slot
- `error`: API call failed after retries (error stored)

---

## Tech stack

### Backend / pipeline
- **Node.js** + **Express** (REST API for the dashboard)
- **BullMQ** (repeatable scheduler + job queues)
- **Redis** (BullMQ broker and schedule persistence)
- **SQLite** with **better-sqlite3** (fast synchronous writes)
- **pino** + **pino-http** (structured logging)

### Dashboard
- **React** (Vite build)
- **recharts** (charts)
- **nginx** (serves the built static frontend)

---

## Backend API (used by the dashboard)

Base URL (from the browser): `http://localhost:3001`

Endpoints:
- **`GET /api/summary`**
  - Returns device + meter success counts for the most recent `scheduled_at`
- **`GET /api/devices`**
  - Returns device list (including `consumer_id`) for the dropdown
- **`GET /api/meters`**
  - Returns meter list (including `consumer_id`) for the dropdown
- **`GET /api/telemetry/historical?type=device|meter&id=...&consumerId=...&date=YYYY-MM-DD`**
  - Calls the external Trace Energy historical API, then returns:
    - **raw**: 288-slot array with null gaps (rendered as bars)
    - **resampled**: 288-slot array with gaps filled by **linear interpolation** (rendered as line)

---

## How the pipeline works (BullMQ scheduler + workers)

### High-level flow
Every 5 minutes on the clock boundary:
1. A BullMQ **repeatable schedule** fires (stored in Redis so it survives restarts).
2. The scheduler reads the current consumers + their devices/meters from SQLite.
3. It enqueues:
   - **1 job per device** (device telemetry)
   - **1 job per consumer** (meter reading)
4. Workers process jobs concurrently:
   - Call the Trace Energy API
   - Write one row per job into SQLite

### Why `scheduled_at` matters
For timeseries correctness over multi-day runs, each row records:
- **`scheduled_at`**: the intended 5-minute boundary timestamp (e.g. 09:05:00)
- **`polled_at`**: when the job actually ran (a few seconds later)

This prevents timestamp drift and makes the “latest poll round” query reliable.

### Reliability features
- **Retries**: each job retries up to **3 attempts** with **exponential backoff**
- **Cleanup**: completed/failed jobs are trimmed to prevent Redis memory growth
- **WAL mode + busy timeout**: avoids “database is locked” under concurrent writes
- **Docker restart policy**: services use `restart: always` for unattended runs

---

## Frontend configuration (backend base URL)

The dashboard runs in the **browser**, so it must call the backend via the host port mapping:
- **`http://localhost:3001`**

Vite reads this value at **build time** via:
- `VITE_APP_BASE_URL`

In Docker Compose, this is passed as a **build arg** to the dashboard image so the static bundle is built with the correct backend base URL.

---

## Troubleshooting

### Pipeline keeps restarting with “Cannot open database because the directory does not exist”
This usually means the DB path and the mounted directory don’t match.
- Ensure `docker-compose.yml` mounts `./data` to `/data`
- Ensure `DB_PATH=/data/asset-register.sqlite3`
- Ensure the host file exists: `./data/asset-register.sqlite3`

### Dashboard loads but API calls fail
- Confirm the backend is reachable in the browser: `http://localhost:3001/api/summary`
- Confirm the dashboard was built with the correct base URL (`VITE_APP_BASE_URL=http://localhost:3001`)

### Port already in use
If you already have something on port 80 or 3001, either stop it or change compose port mappings.

---

## Notes for assessors
- The pipeline is designed to be left running for days and will continue polling every 5 minutes.
- The dashboard refreshes summary data periodically and can request historical charts on demand.

