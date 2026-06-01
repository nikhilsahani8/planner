# Focus Planner

A small backend-ready focus planner MVP with a static frontend and a zero-dependency Node API.

## Run

```powershell
& "C:\Users\nikhi\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" server.js
```

Then open `http://localhost:3000`.

## Test

```powershell
& "C:\Users\nikhi\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" --test
```

## Data

The app persists tasks, sessions, and settings in `data/app.json`.

## Passcode

Set `FOCUS_PASSCODE` to require a passcode for all API data.

Local PowerShell example:

```powershell
$env:FOCUS_PASSCODE="choose-a-private-passcode"
& "C:\Users\nikhi\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" server.js
```

On Netlify, add `FOCUS_PASSCODE` in **Project configuration > Environment variables**, then redeploy.

## Deploy To Netlify

This project includes a Netlify Function version of the API in `netlify/functions/api.mjs`.
On Netlify, app data is stored in Netlify Blobs so the same deployed URL can be used from mobile and desktop.

Recommended deploy settings:

- Build command: leave empty
- Publish directory: `public`
- Functions directory: `netlify/functions`

Netlify will read `netlify.toml`, install `@netlify/blobs`, publish the static frontend, and route `/api/*` requests to the serverless function.

The easiest workflow is to push this folder to a GitHub repository, then in Netlify choose **Add new project** and import that repository. After deploy, open the Netlify URL on your phone and desktop.
