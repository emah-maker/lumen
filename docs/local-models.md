# Local models

Lumen can chat with AI models that run on your own computer, through **Ollama** or **LM Studio**. There is no key and no account, and nothing leaves your computer.

## Set it up

1. Install and start Ollama (it listens on `http://127.0.0.1:11434`) or LM Studio (turn on its local server; it listens on `http://127.0.0.1:1234/v1`), and download at least one model.
2. In Lumen, open **Settings → AI → AI providers → Local (Ollama / LM Studio)**.
3. Switch on **Use local models**, choose the **Server**, and press **Detect**. Lumen lists the models you have installed.
4. Pick one from any model menu, under **Local**.

The address box starts with each server's usual address. Change it if your server listens somewhere else.

**Found by itself.** The first time you open the Local section with no models listed, Lumen looks for LM Studio and Ollama at their usual addresses on this computer. If one is running, it picks that server and lists its models (LM Studio first when both run). The **Use local models** switch stays as it was, so the models join the model menu only when you turn it on. Nothing running is not an error: press **Detect** once you start a server.

## LM Studio: load models and see their stats

With **LM Studio** as the server, the list shows every model you have downloaded, not just the loaded ones. Each row says what LM Studio reports about it: **Loaded** or **Not loaded**, the architecture, the quantization (such as Q4_K_M), the format (GGUF or MLX) and the most context it takes.

- **Load** puts the model in memory, and **Unload** frees it. Lumen says how long the load took. Loading needs LM Studio 0.4 or newer (`/api/v1/models/load` and `/unload`); with an older one, load models in LM Studio itself.
- **Test speed** asks for a short reply and shows the stats LM Studio returns with it: tokens per second, time to the first token, how long the reply took, and the runtime it used (such as llama.cpp with Vulkan or CUDA). LM Studio loads the model first if it isn't loaded, so that first test can be slow.

These only talk to the LM Studio address you saved, under the same rules as chat.

## Where messages go

- Only `localhost`, `127.0.0.1` and `::1` addresses work. Type another address (a server on your network, say) and Lumen asks first: **Use this address anyway**. Once confirmed, your messages and the page text you share go to that host, so use it only for a server you run yourself. Lumen remembers that one host; any other address asks again.
- Chat uses the OpenAI-compatible chat completions endpoint both servers offer (`/v1/chat/completions`, streamed).
- **Detect** reads the server's own list: `/api/tags` (and `/api/show` for what each model can do) for Ollama, `/v1/models` (and `/api/v0/models`) for LM Studio. Lumen does not ask the server for anything at startup; the list is the one Detect last saved. Opening the Local section with no models saved tries both usual addresses once (see **Found by itself**).

## Tools

A model that supports tools can click, type and read in your tabs like any other model. A model that does not gets tools from Lumen, described in its instructions: a basic set (read and click pages, type, tabs, web search, saved memory, your skills, and the plan card in plan mode), or every tool when it is an OpenRouter model with a large context; it is less reliable, and approval cards work the same. The model list marks each one: **Can use tools**, **Basic tools**, or **Tools not known yet** (an older server doesn't say; Lumen tries tools on the first message). If a server refuses tools for a model, Lumen switches that message to basic tools and marks the model. With basic tools, Lumen reads the call formats that Gemma and Qwen models use on their own as well as the one it asks for. A call that is broken or cut off is not run; the model is told what was wrong and can try again.

## What local models don't do

- **Auto** never picks a local model, and a local model is never offered as the stand-in when another one is out of usage.
- If a local model fails (the server is stopped, say), Lumen does not hand the chat to a cloud model. It tells you to start the server.
- Local models don't count toward Usage: there is no limit or price to track.

## Tips

**Very slow replies?** Check that LM Studio is using your graphics card: in its runtime settings, the selected engine must match the card (CUDA for NVIDIA, Vulkan for Intel). With the wrong one it runs on the processor instead. A reasoning model also thinks before every step, so a task with several steps takes several times as long. A sleeping computer pauses the reply.

Small models handle long page text and many tools poorly. Raise the server's context length (Ollama's `num_ctx`, LM Studio's context length) if replies cut off or ignore the page. Lumen assumes about 32,000 tokens of context for local models when it trims a long chat.

Setting: `localAI` in [Settings reference](settings.md).
