# Ollama Railway Proxy

Small Express proxy for a Railway-hosted Ollama service.

## Features
- API key protection
- Stable `/chat` and `/generate` routes
- OpenAI-style `/v1/chat/completions` route
- Forces `think: false` so reasoning traces are not exposed
- Forces `stream: false` for simple JSON responses

## Files
- `server.js`: Express proxy server
- `package.json`: Node package config
- `.env.example`: Environment variable template

## Railway setup
Create a new Railway service from this repo, then add these variables:

- `PROXY_API_KEY`
- `REQUIRE_API_KEY=true`
- `DEFAULT_MODEL=qwen3:8b`
- `OLLAMA_BASE_URL=https://ollama-railway-production-0396.up.railway.app`

Then generate a public domain for the proxy service.

## Local run
```bash
npm install
cp .env.example .env
npm start
```

## Test
Health check:
```bash
curl https://YOUR-PROXY.up.railway.app/health
```

Protected chat:
```bash
curl https://YOUR-PROXY.up.railway.app/chat \
  -H "Authorization: Bearer YOUR_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "messages": [
      {"role": "user", "content": "Say hello in one sentence."}
    ]
  }'
```

Protected generate:
```bash
curl https://YOUR-PROXY.up.railway.app/generate \
  -H "Authorization: Bearer YOUR_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "prompt": "Explain what Railway is in one sentence."
  }'
```

OpenAI-style route:
```bash
curl https://YOUR-PROXY.up.railway.app/v1/chat/completions \
  -H "Authorization: Bearer YOUR_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwen3:8b",
    "messages": [
      {"role": "user", "content": "Write one line about self-hosting."}
    ]
  }'
```

## Recommended next step
Once this is working, switch `OLLAMA_BASE_URL` from the public Ollama URL to Railway private networking so only the proxy talks to Ollama.
