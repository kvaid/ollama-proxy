import express from "express";

const app = express();
app.use(express.json({ limit: "1mb" }));

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.PROXY_API_KEY || "";
const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL || "http://localhost:11434";
const DEFAULT_MODEL = process.env.DEFAULT_MODEL || "qwen3:8b";
const REQUIRE_API_KEY = (process.env.REQUIRE_API_KEY || "true").toLowerCase() === "true";

function unauthorized(res) {
  return res.status(401).json({ error: "Unauthorized" });
}

function checkApiKey(req, res, next) {
  if (!REQUIRE_API_KEY) return next();

  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) return unauthorized(res);

  const token = auth.slice("Bearer ".length).trim();
  if (!API_KEY || token !== API_KEY) return unauthorized(res);

  next();
}

app.get("/health", async (_req, res) => {
  try {
    const upstream = await fetch(`${OLLAMA_BASE_URL}/api/tags`);
    if (!upstream.ok) {
      return res.status(502).json({
        ok: false,
        upstream_status: upstream.status
      });
    }

    const data = await upstream.json();
    return res.json({
      ok: true,
      ollama: OLLAMA_BASE_URL,
      models: data.models?.map((m) => m.name) || []
    });
  } catch (err) {
    return res.status(502).json({
      ok: false,
      error: err.message
    });
  }
});

app.get("/models", checkApiKey, async (_req, res) => {
  try {
    const upstream = await fetch(`${OLLAMA_BASE_URL}/api/tags`);
    const data = await upstream.json();
    return res.status(upstream.status).json(data);
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
});

app.post("/generate", checkApiKey, async (req, res) => {
  try {
    const body = {
      model: req.body.model || DEFAULT_MODEL,
      prompt: req.body.prompt,
      system: req.body.system,
      options: req.body.options,
      format: req.body.format,
      keep_alive: req.body.keep_alive ?? "10m",
      stream: false,
      think: false
    };

    if (!body.prompt) {
      return res.status(400).json({ error: "Missing 'prompt'" });
    }

    const upstream = await fetch(`${OLLAMA_BASE_URL}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });

    const data = await upstream.json();
    return res.status(upstream.status).json(data);
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
});

app.post("/chat", checkApiKey, async (req, res) => {
  try {
    const body = {
      model: req.body.model || DEFAULT_MODEL,
      messages: req.body.messages,
      tools: req.body.tools,
      options: req.body.options,
      format: req.body.format,
      keep_alive: req.body.keep_alive ?? "10m",
      stream: false,
      think: false
    };

    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      return res.status(400).json({ error: "Missing or empty 'messages'" });
    }

    const upstream = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });

    const data = await upstream.json();
    return res.status(upstream.status).json(data);
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
});

app.post("/v1/chat/completions", checkApiKey, async (req, res) => {
  try {
    const model = req.body.model || DEFAULT_MODEL;
    const messages = req.body.messages;

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: "Missing or empty 'messages'" });
    }

    const upstream = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        think: false,
        tools: req.body.tools,
        options: req.body.options,
        format: req.body.response_format?.type === "json_schema" ? "json" : req.body.format,
        keep_alive: req.body.keep_alive ?? "10m"
      })
    });

    const data = await upstream.json();

    if (!upstream.ok) {
      return res.status(upstream.status).json(data);
    }

    const content = data?.message?.content ?? "";
    return res.json({
      id: `chatcmpl-${Date.now()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content
          },
          finish_reason: "stop"
        }
      ],
      usage: {
        prompt_tokens: data?.prompt_eval_count ?? 0,
        completion_tokens: data?.eval_count ?? 0,
        total_tokens: (data?.prompt_eval_count ?? 0) + (data?.eval_count ?? 0)
      },
      raw_ollama: data
    });
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Proxy listening on ${PORT}`);
  console.log(`OLLAMA_BASE_URL=${OLLAMA_BASE_URL}`);
  console.log(`DEFAULT_MODEL=${DEFAULT_MODEL}`);
});
