# Sheets AI Analyst

AI-powered chatbot that analyses your Google Sheets CSV data to diagnose sales issues.

## Deploy to Vercel (5 minutes)

### 1. Install prerequisites
- [Node.js](https://nodejs.org) (v18+)
- [Git](https://git-scm.com)
- A free [GitHub](https://github.com) account
- A free [Vercel](https://vercel.com) account

### 2. Push to GitHub
```bash
cd sheets-analyst
git init
git add .
git commit -m "Initial commit"
# Create a new repo on github.com, then:
git remote add origin https://github.com/YOUR_USERNAME/sheets-analyst.git
git push -u origin main
```

### 3. Deploy on Vercel
1. Go to [vercel.com](https://vercel.com) → **Add New Project**
2. Import your GitHub repo
3. Click **Deploy** — that's it!

Vercel gives you a URL like `https://sheets-analyst-abc123.vercel.app`

## Run locally
```bash
npm install
npm run dev
# Open http://localhost:3000
```

## How to use
1. Export each tab of your Google Sheet as CSV (File → Download → CSV)
2. Drag and drop the CSV files into the app
3. Ask questions about your sales data

## Important note on API key
This app calls the Anthropic API directly from the browser.
For production use, move the API call to a Next.js API route (`/app/api/chat/route.js`)
and store your key in Vercel's environment variables to keep it secure.
