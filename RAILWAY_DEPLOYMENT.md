# Deploying Rainbow Distributors on Railway

This guide walks you through hosting your distribution system on **[Railway](https://railway.app/)** with a cloud PostgreSQL database and high availability.

---

## 🏗 Architecture on Railway

```text
┌────────────────────────────────────────────────────────┐
│                      Railway                           │
│                                                        │
│  ┌─────────────────────────┐   ┌────────────────────┐  │
│  │   Web Service           │   │  PostgreSQL DB     │  │
│  │   - Express API         │◄──┤  (Managed Database)│  │
│  │   - React Static Assets │   │  DATABASE_URL      │  │
│  └───────────┬─────────────┘   └────────────────────┘  │
└──────────────┼─────────────────────────────────────────┘
               │ (HTTPS)
               ▼
       Web Browser / Clients
```

The Express server automatically:
1. Serves the **React web frontend** from `dist/` on all standard routes.
2. Handles all **REST API requests** at `/api/...`.
3. Runs database migrations automatically at startup via `npx prisma db push`.

---

## 🚀 Step-by-Step Deployment Guide

### Step 1: Create the project

1. Log in to [Railway](https://railway.app/) and choose **New Project** > **Deploy from GitHub repo** > `K3SARA/DBMS-PRO`.
2. In the same project, choose **New** > **Database** > **PostgreSQL**. Use a separate database for each customer.

The schema switches to PostgreSQL by itself during the build. Do not run `npm run use:postgres`.

### Step 2: Set the variables

On the web service (not the database), open **Variables** and add:

| Name | Value |
|---|---|
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (`Postgres` is the name of the database service) |
| `ADMIN_PASSWORD` | A password of your own for the first `admin` login, at least 8 characters |
| `NIXPACKS_NODE_VERSION` | `22` |

Do not add `POSTGRES_URL` or `PORT`. Without `ADMIN_PASSWORD`, a random first password is written to the deploy logs.

### Step 3: Deploy and check the logs

Look for `Real PostgreSQL DATABASE_URL detected` and `Distributor Server active`. If the logs say
`SQLite database selected`, `DATABASE_URL` is wrong and data would be lost on the next deploy.

### Step 4: Open the app

1. Choose **Settings** > **Networking** > **Generate Domain**.
2. Log in as `admin` with the `ADMIN_PASSWORD`, then remove that variable. It is only used for the first
   login, or for an admin who still has a default password.

---

## Login protection

- Every API request needs a login. Reps can only use the calls of the rep app.
- Passwords are stored as hashes. A forgotten password cannot be looked up; an administrator sets a new one.
- Changing a password ends all other logins of that user.
- Backup files contain all business data and password hashes. Keep them private.

---

## 🛠 Railway Configuration Details

- **Build Command**: `npm run build` *(compiles Vite React frontend and generates Prisma client)*
- **Start Command**: `npm start` *(pushes DB schema to PostgreSQL and launches Express server)*
- **Configuration File**: [`railway.json`](./railway.json) and [`Procfile`](./Procfile) are already pre-configured in the repository.
