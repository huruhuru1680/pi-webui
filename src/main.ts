import { icon } from "@mariozechner/mini-lit";
import "@mariozechner/mini-lit/dist/ThemeToggle.js";
import { Button } from "@mariozechner/mini-lit/dist/Button.js";
import { Input } from "@mariozechner/mini-lit/dist/Input.js";
import { Agent, type AgentEvent, type AgentMessage } from "@mariozechner/pi-agent-core";
import {
	type Api,
	type Context,
	getModel,
	type Model,
	type SimpleStreamOptions,
	streamSimple,
} from "@mariozechner/pi-ai";
import {
	type AgentState,
	ApiKeyPromptDialog,
	AppStorage,
	applyProxyIfNeeded,
	ChatPanel,
	CustomProvidersStore,
	createJavaScriptReplTool,
	ProviderKeysStore,
	ProvidersModelsTab,
	ProxyTab,
	SessionListDialog,
	SessionsStore,
	SettingsDialog,
	SettingsStore,
	setAppStorage,
} from "@mariozechner/pi-web-ui";
import { html, render } from "lit";
import { Bell, History, Plus, Settings } from "lucide";
import "./app.css";
import { createSystemNotification, customConvertToLlm, registerCustomMessageRenderers } from "./custom-messages";
import { DiskStorageBackend } from "./disk-storage-backend";

registerCustomMessageRenderers();

const BACKEND_ORIGIN = import.meta.env.VITE_BACKEND_ORIGIN ?? "http://127.0.0.1:12000";

const settings = new SettingsStore();
const providerKeys = new ProviderKeysStore();
const sessions = new SessionsStore();
const customProviders = new CustomProvidersStore();

const backend = new DiskStorageBackend(BACKEND_ORIGIN);

let storage!: AppStorage;

const ADDITIONAL_CORS_PROXY_PROVIDERS = new Set(["minimax", "minimax-cn"]);

const shouldAlwaysUseCorsProxy = (provider: string) => ADDITIONAL_CORS_PROXY_PROVIDERS.has(provider.toLowerCase());

const applyAdditionalCorsProxyIfNeeded = <T extends Api>(model: Model<T>, proxyUrl?: string): Model<T> => {
	if (!proxyUrl || !model.baseUrl || !shouldAlwaysUseCorsProxy(model.provider)) {
		return model;
	}

	return {
		...model,
		baseUrl: `${proxyUrl}/?url=${encodeURIComponent(model.baseUrl)}`,
	};
};

const getConfiguredProxyUrl = async (): Promise<string | undefined> => {
	const proxyEnabled = await settings.get<boolean>("proxy.enabled");
	if (!proxyEnabled) return undefined;

	return (await settings.get<string>("proxy.url")) || undefined;
};

const getLastUsedModel = async (): Promise<{ provider: string; modelId: string } | undefined> => {
	const value = await settings.get<{ provider: string; modelId: string }>("lastUsedModel");
	return value ?? undefined;
};

const streamWithAppProxy = async (model: Model<any>, context: Context, options?: SimpleStreamOptions) => {
	const proxyUrl = await getConfiguredProxyUrl();
	const upstreamProxiedModel = applyProxyIfNeeded(model, options?.apiKey || "", proxyUrl);
	const proxiedModel =
		upstreamProxiedModel === model ? applyAdditionalCorsProxyIfNeeded(model, proxyUrl) : upstreamProxiedModel;

	return streamSimple(proxiedModel, context, options);
};

let currentSessionId: string | undefined;
let currentTitle = "";
let isEditingTitle = false;
let agent: Agent;
let chatPanel: ChatPanel;
let agentUnsubscribe: (() => void) | undefined;

const generateTitle = (messages: AgentMessage[]): string => {
	const firstUserMsg = messages.find((message) => message.role === "user" || message.role === "user-with-attachments");
	if (!firstUserMsg || (firstUserMsg.role !== "user" && firstUserMsg.role !== "user-with-attachments")) return "";

	let text = "";
	const content = firstUserMsg.content;

	if (typeof content === "string") {
		text = content;
	} else {
		const textBlocks = content.filter((block: any) => block.type === "text");
		text = textBlocks.map((block: any) => block.text || "").join(" ");
	}

	text = text.trim();
	if (!text) return "";

	const sentenceEnd = text.search(/[.!?]/);
	if (sentenceEnd > 0 && sentenceEnd <= 50) {
		return text.substring(0, sentenceEnd + 1);
	}
	return text.length <= 50 ? text : `${text.substring(0, 47)}...`;
};

const shouldSaveSession = (messages: AgentMessage[]): boolean => {
	const hasUserMsg = messages.some(
		(message: any) => message.role === "user" || message.role === "user-with-attachments",
	);
	const hasAssistantMsg = messages.some((message: any) => message.role === "assistant");
	return hasUserMsg && hasAssistantMsg;
};

const refreshAgentMessages = () => {
	// pi-agent-core mutates the transcript array in place; Lit child components
	// need a new array reference to notice completed messages.
	agent.state.messages = [...agent.state.messages];
	return agent.state.messages;
};

const renderAfterAgentSettles = () => {
	window.setTimeout(() => {
		refreshAgentMessages();
		renderApp();
		chatPanel.agentInterface?.requestUpdate();
	}, 0);
};

const saveSession = async () => {
	if (!storage.sessions || !currentSessionId || !agent || !currentTitle) return;

	const state = agent.state;
	if (!shouldSaveSession(state.messages)) return;

	try {
		const sessionData = {
			id: currentSessionId,
			title: currentTitle,
			model: state.model!,
			thinkingLevel: state.thinkingLevel,
			messages: state.messages,
			createdAt: new Date().toISOString(),
			lastModified: new Date().toISOString(),
		};

		const metadata = {
			id: currentSessionId,
			title: currentTitle,
			createdAt: sessionData.createdAt,
			lastModified: sessionData.lastModified,
			messageCount: state.messages.length,
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					total: 0,
				},
			},
			modelId: state.model?.id || null,
			thinkingLevel: state.thinkingLevel,
			preview: generateTitle(state.messages),
		};

		await storage.sessions.save(sessionData, metadata);

		if (state.model) {
			await settings.set("lastUsedModel", {
				provider: state.model.provider,
				modelId: state.model.id,
			});
		}
	} catch (err) {
		console.error("Failed to save session:", err);
	}
};

const updateUrl = (sessionId: string) => {
	const url = new URL(window.location.href);
	url.searchParams.set("session", sessionId);
	window.history.replaceState({}, "", url);
};

const createAgent = async (initialState?: Partial<AgentState>) => {
	if (agentUnsubscribe) {
		agentUnsubscribe();
	}

	let model = initialState?.model;
	if (!model) {
		const lastUsed = await getLastUsedModel();
		if (lastUsed) {
			try {
				model = getModel(lastUsed.provider as any, lastUsed.modelId);
			} catch {
				model = getModel("anthropic", "claude-sonnet-4-5-20250929");
			}
		} else {
			model = getModel("anthropic", "claude-sonnet-4-5-20250929");
		}
	}

	agent = new Agent({
		initialState: initialState || {
			systemPrompt: `You are a helpful AI assistant with access to various tools.

Available tools:
- JavaScript REPL: Execute JavaScript code in a sandboxed browser environment (can do calculations, get time, process data, create visualizations, etc.)
- Artifacts: Create interactive HTML, SVG, Markdown, and text artifacts

Feel free to use these tools when needed to provide accurate and helpful responses.`,
			model,
			thinkingLevel: "off",
			messages: [],
			tools: [],
		},
		convertToLlm: customConvertToLlm,
		streamFn: streamWithAppProxy,
	});

	agentUnsubscribe = agent.subscribe((event: AgentEvent) => {
		if (event.type !== "message_end" && event.type !== "agent_end") return;

		const messages = refreshAgentMessages();

		if (!currentTitle && shouldSaveSession(messages)) {
			currentTitle = generateTitle(messages);
		}

		if (!currentSessionId && shouldSaveSession(messages)) {
			currentSessionId = crypto.randomUUID();
			updateUrl(currentSessionId);
		}

		if (currentSessionId) {
			saveSession();
		}

		renderApp();
		if (event.type === "agent_end") {
			renderAfterAgentSettles();
		}
	});

	await chatPanel.setAgent(agent, {
		onApiKeyRequired: async (provider: string) => {
			return await ApiKeyPromptDialog.prompt(provider);
		},
		toolsFactory: (_agent, _agentInterface, _artifactsPanel, runtimeProvidersFactory) => {
			const replTool = createJavaScriptReplTool();
			replTool.runtimeProvidersFactory = runtimeProvidersFactory;
			return [replTool];
		},
	});
};

const loadSession = async (sessionId: string): Promise<boolean> => {
	if (!storage.sessions) return false;

	const sessionData = await storage.sessions.get(sessionId);
	if (!sessionData) {
		console.error("Session not found:", sessionId);
		return false;
	}

	currentSessionId = sessionId;
	const metadata = await storage.sessions.getMetadata(sessionId);
	currentTitle = metadata?.title || "";

	await createAgent({
		model: sessionData.model,
		thinkingLevel: sessionData.thinkingLevel,
		messages: sessionData.messages,
		tools: [],
	});

	updateUrl(sessionId);
	renderApp();
	return true;
};

const newSession = () => {
	const url = new URL(window.location.href);
	url.search = "";
	window.location.href = url.toString();
};

const renderApp = () => {
	const app = document.getElementById("app");
	if (!app) return;

	const appHtml = html`
		<div class="w-full h-screen flex flex-col bg-background text-foreground overflow-hidden">
			<div class="relative flex items-center justify-between border-b border-border shrink-0 bg-white">
				<div class="absolute left-1/2 top-2 w-[420px] -translate-x-1/2 rounded-full bg-emerald-100 px-4 py-1 text-center text-xs font-medium text-emerald-800">
					● Connected to local backend at 127.0.0.1:12000 — sessions are saved to disk
				</div>
				<div class="flex items-center gap-2 px-4 py-2">
					${Button({
						variant: "ghost",
						size: "sm",
						children: icon(History, "sm"),
						onClick: () => {
							SessionListDialog.open(
								async (sessionId) => {
									await loadSession(sessionId);
								},
								(deletedSessionId) => {
									if (deletedSessionId === currentSessionId) {
										newSession();
									}
								},
							);
						},
						title: "Sessions",
					})}
					${Button({
						variant: "ghost",
						size: "sm",
						children: icon(Plus, "sm"),
						onClick: newSession,
						title: "Delete session",
					})}

					${
						currentTitle
							? isEditingTitle
								? html`<div class="flex items-center gap-2">
										${Input({
											type: "text",
											value: currentTitle,
											className: "text-sm w-64",
											onChange: async (event: Event) => {
												const newTitle = (event.target as HTMLInputElement).value.trim();
												if (newTitle && newTitle !== currentTitle && storage.sessions && currentSessionId) {
													await storage.sessions.updateTitle(currentSessionId, newTitle);
													currentTitle = newTitle;
												}
												isEditingTitle = false;
												renderApp();
											},
											onKeyDown: async (event: KeyboardEvent) => {
												if (event.key === "Enter") {
													const newTitle = (event.target as HTMLInputElement).value.trim();
													if (
														newTitle &&
														newTitle !== currentTitle &&
														storage.sessions &&
														currentSessionId
													) {
														await storage.sessions.updateTitle(currentSessionId, newTitle);
														currentTitle = newTitle;
													}
													isEditingTitle = false;
													renderApp();
												} else if (event.key === "Escape") {
													isEditingTitle = false;
													renderApp();
												}
											},
										})}
									</div>`
								: html`<button
										class="px-2 py-1 text-sm text-foreground hover:bg-secondary rounded transition-colors"
										@click=${() => {
											isEditingTitle = true;
											renderApp();
											requestAnimationFrame(() => {
												const input = app?.querySelector('input[type="text"]') as HTMLInputElement;
												if (input) {
													input.focus();
													input.select();
												}
											});
										}}
										title="Click to edit title"
									>
										${currentTitle}
									</button>`
							: html`<span class="text-base font-semibold text-foreground">Pi Web UI</span>`
					}
				</div>
				<div class="flex items-center gap-1 px-2">
					${Button({
						variant: "ghost",
						size: "sm",
						children: icon(Bell, "sm"),
						onClick: () => {
							if (agent) {
								agent.steer(
									createSystemNotification(
										"This is a custom message! It appears in the UI but is never sent to the LLM.",
									),
								);
							}
						},
						title: "Demo: Add Custom Notification",
					})}
					<theme-toggle></theme-toggle>
					${Button({
						variant: "ghost",
						size: "sm",
						children: icon(Settings, "sm"),
						onClick: () => SettingsDialog.open([new ProvidersModelsTab(), new ProxyTab()]),
					})}
				</div>
			</div>

			${chatPanel}
		</div>
	`;

	render(appHtml, app);
};

async function initApp() {
	const app = document.getElementById("app");
	if (!app) throw new Error("App container not found");

	render(
		html`
			<div class="w-full h-screen flex items-center justify-center bg-background text-foreground">
				<div class="text-muted-foreground">Loading...</div>
			</div>
		`,
		app,
	);

	chatPanel = new ChatPanel();

	const urlParams = new URLSearchParams(window.location.search);
	const sessionIdFromUrl = urlParams.get("session");

	if (sessionIdFromUrl) {
		const loaded = await loadSession(sessionIdFromUrl);
		if (!loaded) {
			newSession();
			return;
		}
	} else {
		await createAgent();
	}

	renderApp();
}

async function bootstrapStorage(): Promise<void> {
	await backend.ensureHealthy();
	settings.setBackend(backend);
	providerKeys.setBackend(backend);
	customProviders.setBackend(backend);
	sessions.setBackend(backend);
	storage = new AppStorage(settings, providerKeys, sessions, customProviders, backend);
	setAppStorage(storage);
}

void (async () => {
	try {
		await bootstrapStorage();
		await initApp();
	} catch (err) {
		console.error(err);
		const app = document.getElementById("app");
		const message =
			err instanceof Error ? err.message : "Failed to connect to local storage backend. Run `npm run backend`.";
		if (app) {
			render(
				html`<div class="w-full min-h-screen flex items-center justify-center bg-background text-foreground p-8">
					<div class="max-w-lg space-y-4">
						<h1 class="text-lg font-semibold">Storage backend unavailable</h1>
						<p class="text-sm text-muted-foreground">${message}</p>
						<p class="text-sm text-muted-foreground">
							Start the local backend in another terminal:
							<code class="block mt-2 rounded bg-secondary px-2 py-1 font-mono text-xs">npm run backend</code>
						</p>
					</div>
				</div>`,
				app,
			);
		}
	}
})();
