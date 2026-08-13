# GolfBoyz Live

Live scoring dashboard for the GolfBoyz contest.

## Local Run

```bash
npm install
npm start
```

Open `http://localhost:5177`.

## Render Deploy

1. Push this folder to a GitHub repo.
2. In Render, create a new Blueprint or Web Service from that repo.
3. If using the Blueprint, Render will read `render.yaml`.
4. If creating a Web Service manually:
   - Runtime: Node
   - Build command: `npm ci`
   - Start command: `npm start`
   - Health check path: `/api/health`

The app uses the contest JSON files in `data/`. To update weekly squads, add or edit the latest JSON file and redeploy.
