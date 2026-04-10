import express from "express";
import crypto from "crypto";

const app = express();
app.use(express.json({ limit: "1mb" }));

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.PROXY_API_KEY || "";
const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL || "http://localhost:11434";
const DEFAULT_MODEL = process.env.DEFAULT_MODEL || "qwen3:8b";
const REQUIRE_API_KEY = (process.env.REQUIRE_API_KEY || "true").toLowerCase() === "true";
const DEFAULT_KEEP_ALIVE = process.env.DEFAULT_KEEP_ALIVE || "10m";
const SESSION_TTL_MS = Number(process.env.SESSION_TTL_MS || 1000 * 60 * 60 * 6);
const MAX_SESSION_MESSAGES = Number(process.env.MAX_SESSION_MESSAGES || 20);
const ENABLE_OPENAI_ROUTE = (process.env.ENABLE_OPENAI_ROUTE || "true").toLowerCase() === "true";

const sessions = new Map();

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

function generateSessionId() {
  return crypto.randomBytes(16).toString("hex");
}

function pruneExpiredSessions() {
  const now = Date.now();
  for (const [sessionId, session] of sessions.entries()) {
    if (session.expiresAt <= now) {
      sessions.delete(sessionId);
    }
  }
}

function getOrCreateSession(sessionId) {
  pruneExpiredSessions();

  let id = sessionId;
  if (!id) {
    id = generateSessionId();
  }

  let session = sessions.get(id);
  if (!session) {
    session = {
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      expiresAt: Date.now() + SESSION_TTL_MS
    };
    sessions.set(id, session);
  } else {
    session.updatedAt = Date.now();
    session.expiresAt = Date.now() + SESSION_TTL_MS;
  }

  return { sessionId: id, session };
}

function sanitizeMessage(message) {
  if (!message || typeof message !== "object") return null;
  const role = typeof message.role === "string" ? message.role : null;
  const content = typeof message.content === "string" ? message.content : null;
  if (!role || content === null) return null;
  return { role, content };
}

function trimSessionMessages(messages) {
  if (messages.length <= MAX_SESSION_MESSAGES) return messages;
  return messages.slice(messages.length - MAX_SESSION_MESSAGES);
}

async function safeJson(upstream) {
  const text = await upstream.text();
  try {
    return JSON.parse(text);
  } catch {
    return { error: text || "Invalid upstream response" };
  }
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
      models: data.models?.map((m) => m.name) || [],
      sessions: sessions.size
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
    const data = await safeJson(upstream);
    return res.status(upstream.status).json(data);
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
});

app.post("/sessions", checkApiKey, (req, res) => {
  const requestedSessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId.trim() : "";
  const { sessionId, session } = getOrCreateSession(requestedSessionId || undefined);

  return res.status(requestedSessionId ? 200 : 201).json({
    sessionId,
    messageCount: session.messages.length,
    expiresAt: new Date(session.expiresAt).toISOString()
  });
});

app.get("/sessions/:sessionId", checkApiKey, (req, res) => {
  pruneExpiredSessions();
  const session = sessions.get(req.params.sessionId);
  if (!session) {
    return res.status(404).json({ error: "Session not found" });
  }

  return res.json({
    sessionId: req.params.sessionId,
    messageCount: session.messages.length,
    messages: session.messages,
    createdAt: new Date(session.createdAt).toISOString(),
    updatedAt: new Date(session.updatedAt).toISOString(),
    expiresAt: new Date(session.expiresAt).toISOString()
  });
});

app.delete("/sessions/:sessionId", checkApiKey, (req, res) => {
  const deleted = sessions.delete(req.params.sessionId);
  return res.json({ deleted, sessionId: req.params.sessionId });
});

app.post("/generate", checkApiKey, async (req, res) => {
  try {
    const body = {
      model: req.body.model || DEFAULT_MODEL,
      prompt: req.body.prompt,
      system: req.body.system,
      options: req.body.options,
      format: req.body.format,
      keep_alive: req.body.keep_alive ?? DEFAULT_KEEP_ALIVE,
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

    const data = await safeJson(upstream);
    return res.status(upstream.status).json(data);
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
});

app.post("/chat", checkApiKey, async (req, res) => {
  try {
    const incomingMessages = Array.isArray(req.body.messages)
      ? req.body.messages.map(sanitizeMessage).filter(Boolean)
      : [];
    const sessionIdFromBody = typeof req.body.sessionId === "string" ? req.body.sessionId.trim() : "";
    const sessionIdFromHeader = typeof req.headers["x-session-id"] === "string" ? req.headers["x-session-id"].trim() : "";
    const useSession = Boolean(sessionIdFromBody || sessionIdFromHeader || req.body.createSession);

    let sessionPayload = null;
    let mergedMessages = incomingMessages;

    if (useSession) {
      const { sessionId, session } = getOrCreateSession(sessionIdFromBody || sessionIdFromHeader || undefined);
      mergedMessages = [...session.messages, ...incomingMessages];
      sessionPayload = { sessionId, session };
    }

    if (!Array.isArray(mergedMessages) || mergedMessages.length === 0) {
      return res.status(400).json({ error: "Missing or empty 'messages'" });
    }

    const upstream = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: req.body.model || DEFAULT_MODEL,
        messages: mergedMessages,
        tools: req.body.tools,
        options: req.body.options,
        format: req.body.format,
        keep_alive: req.body.keep_alive ?? DEFAULT_KEEP_ALIVE,
        stream: false,
        think: false
      })
    });

    const data = await safeJson(upstream);

    if (upstream.ok && sessionPayload) {
      const assistantMessage = sanitizeMessage(data?.message);
      const updatedMessages = assistantMessage
        ? [...mergedMessages, assistantMessage]
        : [...mergedMessages];
      sessionPayload.session.messages = trimSessionMessages(updatedMessages);
      sessionPayload.session.updatedAt = Date.now();
      sessionPayload.session.expiresAt = Date.now() + SESSION_TTL_MS;
    }

    return res.status(upstream.status).json({
      ...data,
      sessionId: sessionPayload?.sessionId,
      sessionMessageCount: sessionPayload?.session.messages.length
    });
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
});

if (ENABLE_OPENAI_ROUTE) {
  app.post("/v1/chat/completions", checkApiKey, async (req, res) => {
    try {
      const model = req.body.model || DEFAULT_MODEL;
      const messages = Array.isArray(req.body.messages)
        ? req.body.messages.map(sanitizeMessage).filter(Boolean)
        : [];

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
          keep_alive: req.body.keep_alive ?? DEFAULT_KEEP_ALIVE
        })
      });

      const data = await safeJson(upstream);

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
}

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Proxy listening on ${PORT}`);
  console.log(`OLLAMA_BASE_URL=${OLLAMA_BASE_URL}`);
  console.log(`DEFAULT_MODEL=${DEFAULT_MODEL}`);
  console.log(`SESSION_TTL_MS=${SESSION_TTL_MS}`);
  console.log(`MAX_SESSION_MESSAGES=${MAX_SESSION_MESSAGES}`);
});
