export interface McpToolDef {
  name: string;
  description: string;
  action: string;
  inputSchema: Record<string, unknown>;
}

const GROUP_COLOR_ENUM = [
  "grey",
  "blue",
  "red",
  "yellow",
  "green",
  "pink",
  "purple",
  "cyan",
  "orange",
];

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: "browser_status",
    action: "get_status",
    description:
      "Check whether the user's Chrome/Brave extension is connected to the relay and get browser, active-tab, tab-group, and visual-cursor status.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "browser_list_tabs",
    action: "list_tabs",
    description: "List all open tabs (including groupId) and tab groups in the connected Chrome/Brave browser.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "browser_open_tab",
    action: "open_tab",
    description:
      "Open a URL in a new tab (auto-grouped into the Antigravity tab group by default, or into an optional named task group) and optionally wait for it to finish loading.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Full http:// or https:// URL to open." },
        active: {
          type: "boolean",
          description:
            "Bring the new tab to the front. Omit to respect the user's Follow Agent setting (opens in background when Follow Agent is OFF, foreground when ON); pass true or false to override.",
        },
        waitForLoad: { type: "boolean", description: "Wait until loading completes (default true)." },
        group: {
          type: "boolean",
          description: "Auto-group this tab when Auto-Group is enabled (default true; pass false to opt out).",
        },
        groupTitle: {
          type: "string",
          description: "Optional task-specific tab group name override (e.g. 'Research', max 32 chars).",
        },
        groupColor: {
          type: "string",
          enum: GROUP_COLOR_ENUM,
          description: "Optional tab group color override.",
        },
      },
      required: ["url"],
    },
  },
  {
    name: "browser_navigate",
    action: "navigate",
    description: "Navigate an existing tab (or active tab) to a URL and wait for it to load.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Destination URL." },
        tabId: { type: "number", description: "Target tab ID (omit for active tab)." },
        waitForLoad: { type: "boolean", description: "Wait for load complete (default true)." },
        group: { type: "boolean", description: "Pass false to skip auto-grouping this tab." },
        groupTitle: { type: "string", description: "Optional task-specific tab group name override." },
        groupColor: { type: "string", enum: GROUP_COLOR_ENUM, description: "Optional tab group color override." },
      },
      required: ["url"],
    },
  },
  {
    name: "browser_group_tabs",
    action: "group_tabs",
    description:
      "Group one or more unpinned tabs into a named/colored browser tab group, or rename/recolor/collapse an existing tab group.",
    inputSchema: {
      type: "object",
      properties: {
        tabIds: {
          type: "array",
          items: { type: "number" },
          description: "List of tab IDs (in the same window) to group. Omit if updating an existing groupId.",
        },
        tabId: { type: "number", description: "Convenience single tab ID to group." },
        groupId: { type: "number", description: "Existing tab group ID to add tabs to or update." },
        title: { type: "string", description: "Group label shown on the tab strip (max 32 chars)." },
        color: { type: "string", enum: GROUP_COLOR_ENUM, description: "Tab group color." },
        collapsed: { type: "boolean", description: "Collapse (true) or expand (false) the tab group." },
      },
    },
  },
  {
    name: "browser_ungroup_tabs",
    action: "ungroup_tabs",
    description:
      "Remove specified tabs from their tab groups, or ungroup all tabs inside Antigravity-managed tab groups when tabIds is omitted.",
    inputSchema: {
      type: "object",
      properties: {
        tabIds: {
          type: "array",
          items: { type: "number" },
          description: "Specific tab IDs to ungroup. Omit to ungroup Antigravity-managed groups.",
        },
        tabId: { type: "number", description: "Convenience single tab ID to ungroup." },
        agentOnly: {
          type: "boolean",
          description: "When tabIds is omitted, only ungroup Antigravity-managed groups (default true).",
        },
      },
    },
  },
  {
    name: "browser_activate_tab",
    action: "activate_tab",
    description: "Focus/switch to a specific tab by ID.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Tab ID to activate." },
      },
      required: ["tabId"],
    },
  },
  {
    name: "browser_close_tab",
    action: "close_tab",
    description: "Close a tab by ID.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Tab ID to close." },
      },
      required: ["tabId"],
    },
  },
  {
    name: "browser_get_page_content",
    action: "get_page_content",
    description:
      "Extract visible text, headings, links, and an indexed interactive element map (refs like e1, e2) from a tab for clicking/typing/form automation.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID (omit for active tab)." },
        maxTextChars: { type: "number", description: "Max page text characters (default 20000)." },
        includeLinks: { type: "boolean", description: "Include link list (default true)." },
        includeInteractive: {
          type: "boolean",
          description: "Index clickable/input elements with ref IDs (default true).",
        },
      },
    },
  },
  {
    name: "browser_screenshot",
    action: "screenshot",
    description:
      "Capture a screenshot of the active/specified tab (auto-hides visual agent cursor overlay; supports fullPage via Chrome debugger).",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID (omit for active tab)." },
        fullPage: {
          type: "boolean",
          description: "Capture full scrollable page via debugger (default false).",
        },
        format: { type: "string", enum: ["jpeg", "png"], description: "Image format (default jpeg)." },
        quality: { type: "number", description: "JPEG quality 20-95 (default 75)." },
      },
    },
  },
  {
    name: "browser_click",
    action: "click",
    description:
      "Perform a real mouse click using Chrome debugger (with animated in-page visual agent cursor & focus highlight) on a ref (from browser_get_page_content), CSS selector, visible text, or (x, y) viewport coordinates.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID (omit for active tab)." },
        ref: { type: "string", description: "Element ref ID such as e5." },
        selector: { type: "string", description: "CSS selector." },
        text: { type: "string", description: "Visible button/link text to match." },
        x: { type: "number", description: "Viewport X coordinate." },
        y: { type: "number", description: "Viewport Y coordinate." },
        button: { type: "string", enum: ["left", "right", "middle"], description: "Mouse button (default left)." },
        clickCount: { type: "number", description: "1 for single click, 2 for double click." },
      },
    },
  },
  {
    name: "browser_type",
    action: "type_text",
    description:
      "Focus an element (ref/selector) with visual focus highlight and type text using real keyboard events (works with React/Vue/Angular inputs). Optionally clear first or press Enter.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID (omit for active tab)." },
        ref: { type: "string", description: "Element ref ID such as e3." },
        selector: { type: "string", description: "CSS selector." },
        text: { type: "string", description: "Text to type." },
        clear: { type: "boolean", description: "Clear existing value first (default false)." },
        pressEnter: { type: "boolean", description: "Press Enter after typing (default false)." },
      },
      required: ["text"],
    },
  },
  {
    name: "browser_press_key",
    action: "press_key",
    description:
      "Press a keyboard key or shortcut (e.g. Enter, Tab, Escape, Backspace, ArrowDown, PageDown, Control+a, Meta+k).",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID (omit for active tab)." },
        key: { type: "string", description: "Key name or modifier combo (e.g. Enter, Control+l)." },
      },
      required: ["key"],
    },
  },
  {
    name: "browser_select_option",
    action: "select_option",
    description: "Select an option in an HTML <select> dropdown by value or visible label.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID (omit for active tab)." },
        ref: { type: "string", description: "Element ref ID." },
        selector: { type: "string", description: "CSS selector." },
        value: { type: "string", description: "Option value or visible text label." },
      },
      required: ["value"],
    },
  },
  {
    name: "browser_fill_form",
    action: "fill_form",
    description:
      "Fill multiple form fields (text inputs, textareas, selects, checkboxes, radios) in one call and optionally submit.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID (omit for active tab)." },
        fields: {
          type: "array",
          description: "List of fields to fill.",
          items: {
            type: "object",
            properties: {
              ref: { type: "string" },
              selector: { type: "string" },
              type: { type: "string", enum: ["text", "select", "checkbox", "radio"] },
              value: { description: "String for text/select, boolean for checkbox/radio." },
            },
            required: ["value"],
          },
        },
        submitRef: { type: "string", description: "Optional button ref to click after filling." },
        submitSelector: { type: "string", description: "Optional button selector to click after filling." },
      },
      required: ["fields"],
    },
  },
  {
    name: "browser_scroll",
    action: "scroll",
    description: "Scroll the page (up/down/top/bottom or px delta) or scroll a ref/selector into view.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID (omit for active tab)." },
        direction: { type: "string", enum: ["down", "up", "top", "bottom"] },
        amount: { type: "number", description: "Scroll pixels for up/down (default 600)." },
        ref: { type: "string", description: "Element ref to scroll into view." },
        selector: { type: "string", description: "CSS selector to scroll into view." },
      },
    },
  },
  {
    name: "browser_wait_for",
    action: "wait_for",
    description: "Wait until a CSS selector, text snippet, or URL substring appears in the tab.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID (omit for active tab)." },
        selector: { type: "string" },
        text: { type: "string" },
        urlIncludes: { type: "string" },
        timeoutMs: { type: "number", description: "Max wait in ms (default 15000)." },
      },
    },
  },
  {
    name: "browser_fetch_pdf",
    action: "fetch_pdf",
    description:
      "Fetch a PDF open in a tab (or by URL) using the user's existing browser cookies/login, upload it to the relay in chunks, and return a downloadUrl (/api/blob/:blobId) so the agent can download and fully analyze the PDF.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Tab ID showing or linking to a PDF (omit for active tab)." },
        url: { type: "string", description: "Explicit PDF URL to fetch with browser credentials." },
        maxBytes: { type: "number", description: "Max allowed PDF size in bytes (default 26214400 = 25 MB)." },
      },
    },
  },
  {
    name: "browser_eval_js",
    action: "eval_js",
    description:
      "Evaluate JavaScript inside the page (requires the user to turn on 'Allow arbitrary JS eval' in the extension popup).",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID (omit for active tab)." },
        code: { type: "string", description: "JavaScript expression or body returning a JSON-serializable value." },
      },
      required: ["code"],
    },
  },
  {
    name: "browser_detach_debugger",
    action: "detach_debugger",
    description:
      "Detach the Chrome debugger from a tab (or all tabs) to hide both the browser debugging banner and the visual agent cursor overlay.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional tab ID; omit to detach all." },
      },
    },
  },
];
