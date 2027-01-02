import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlobalShortcutListener } from '../../components/GlobalShortcutListener';
import { ToolOptionsBar } from '../../components/ToolOptionsBar';
import { Header } from '../../components/Header';
import { FloatingPanelWindow } from '../../components/FloatingPanelWindow';
import {
  toolStoreActions,
  useToolStore,
  uiStoreActions,
  useUiStore,
  workspaceStoreActions,
} from '../../stores';
import type { FloatingPanelState } from '../../types/workspace';
import { shortcutManager } from '../shortcutManager';
import type { CanvasSelection, TransformSession } from '../../types/editor';

class TestTextNode {
  public nodeType = 3;
  public nodeName = '#text';
  public parentNode: TestElement | null = null;
  constructor(
    public nodeValue: string,
    public ownerDocument: TestDocument
  ) {}
}

class TestElement extends EventTarget {
  public nodeType = 1;
  public nodeName: string;
  public tagName: string;
  public namespaceURI = 'http://www.w3.org/1999/xhtml';
  public parentNode: TestElement | null = null;
  public childNodes: Array<TestElement | TestTextNode> = [];
  public style: Record<string, string> = {};
  public attributes = new Map<string, string>();
  public className = '';
  public disabled = false;

  constructor(
    tagName: string,
    public ownerDocument: TestDocument
  ) {
    super();
    this.tagName = tagName.toUpperCase();
    this.nodeName = this.tagName;
  }

  get children(): TestElement[] {
    return this.childNodes.filter((n): n is TestElement => n instanceof TestElement);
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get lastChild() {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): TestElement | TestTextNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? this.parentNode.childNodes[idx + 1] ?? null : null;
  }
  get textContent(): string {
    return this.childNodes
      .map((n) => (n instanceof TestTextNode ? n.nodeValue : n.textContent))
      .join('');
  }
  set textContent(value: string) {
    this.childNodes = value ? [new TestTextNode(value, this.ownerDocument)] : [];
  }

  appendChild<T extends TestElement | TestTextNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild<T extends TestElement | TestTextNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) this.childNodes.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  insertBefore<T extends TestElement | TestTextNode>(
    node: T,
    ref: TestElement | TestTextNode | null
  ): T {
    if (!ref) return this.appendChild(node);
    if (node.parentNode) node.parentNode.removeChild(node);
    const idx = this.childNodes.indexOf(ref);
    node.parentNode = this;
    if (idx >= 0) this.childNodes.splice(idx, 0, node);
    else this.childNodes.push(node);
    return node;
  }
  setAttribute(name: string, value: string) {
    const v = String(value);
    this.attributes.set(name, v);
    if (name === 'class') this.className = v;
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === 'class') this.className = '';
  }
  findByTestId(id: string): TestElement | null {
    if (this.getAttribute('data-testid') === id) return this;
    for (const child of this.children) {
      const hit = child.findByTestId(id);
      if (hit) return hit;
    }
    return null;
  }
  closest(selector: string): TestElement | null {
    const attrMatch = /^\[([^=\]]+)="([^"]*)"\]$/.exec(selector.trim());
    let cur: TestElement | null = this;
    while (cur) {
      if (attrMatch) {
        if (cur.getAttribute(attrMatch[1]) === attrMatch[2]) return cur;
      } else if (cur.tagName.toLowerCase() === selector.trim().toLowerCase()) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }
  hasClassInSubtree(token: string): boolean {
    if (this.className.split(/\s+/).includes(token)) return true;
    for (const child of this.children) {
      if (child.hasClassInSubtree(token)) return true;
    }
    return false;
  }
  getBoundingClientRect() {
    return {
      left: 0,
      top: 0,
      right: 100,
      bottom: 30,
      width: 100,
      height: 30,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
  }
  dispatchEvent(ev: Event): boolean {
    const res = super.dispatchEvent(ev);
    if (ev.bubbles && this.parentNode) {
      Object.defineProperty(ev, 'target', { value: ev.target ?? this, configurable: true });
      this.parentNode.dispatchEvent(ev);
    }
    return res;
  }
  click() {
    const ev = new Event('click', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'target', { value: this, configurable: true });
    this.dispatchEvent(ev);
  }
}

class TestDocument extends EventTarget {
  public nodeType = 9;
  public documentElement: TestElement;
  public head: TestElement;
  public body: TestElement;
  public defaultView: unknown = null;

  constructor() {
    super();
    this.documentElement = new TestElement('html', this);
    this.head = new TestElement('head', this);
    this.body = new TestElement('body', this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string) {
    return new TestElement(tag, this);
  }
  createElementNS(_ns: string, tag: string) {
    return new TestElement(tag, this);
  }
  createTextNode(text: string) {
    return new TestTextNode(text, this);
  }
}

function installMiniDom() {
  const doc = new TestDocument();
  const win = new EventTarget() as EventTarget & Record<string, unknown>;
  win.document = doc;
  win.navigator = { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', platform: 'Win32' };
  win.innerWidth = 1280;
  win.innerHeight = 800;
  win.setTimeout = globalThis.setTimeout.bind(globalThis);
  win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
  win.requestAnimationFrame = (cb: FrameRequestCallback) =>
    globalThis.setTimeout(() => cb(Date.now()), 0);
  win.cancelAnimationFrame = (id: number) => globalThis.clearTimeout(id);
  win.HTMLElement = TestElement;
  win.Element = TestElement;
  win.Node = TestElement;
  win.HTMLIFrameElement = class HTMLIFrameElement {};
  win.CustomEvent =
    globalThis.CustomEvent ??
    class CustomEvent<T = unknown> extends Event {
      detail: T;
      constructor(type: string, params?: CustomEventInit<T>) {
        super(type, params);
        this.detail = params?.detail as T;
      }
    };
  doc.defaultView = win;

  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevElement = (globalThis as Record<string, unknown>).Element;
  const prevHTMLIFrameElement = (globalThis as Record<string, unknown>).HTMLIFrameElement;
  const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).HTMLElement = TestElement;
  (globalThis as Record<string, unknown>).Element = TestElement;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = win.HTMLIFrameElement;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  return {
    doc,
    win,
    container,
    dispatchKeyDown(init: {
      key: string;
      code: string;
      ctrlKey?: boolean;
      shiftKey?: boolean;
      altKey?: boolean;
      metaKey?: boolean;
    }) {
      const ev = new Event('keydown', { bubbles: true, cancelable: true }) as Event &
        Record<string, unknown>;
      ev.key = init.key;
      ev.code = init.code;
      ev.ctrlKey = Boolean(init.ctrlKey);
      ev.shiftKey = Boolean(init.shiftKey);
      ev.altKey = Boolean(init.altKey);
      ev.metaKey = Boolean(init.metaKey);
      ev.repeat = false;
      ev.isComposing = false;
      Object.defineProperty(ev, 'target', { value: doc.body });
      win.dispatchEvent(ev);
      return ev;
    },
    cleanup() {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
      (globalThis as Record<string, unknown>).Element = prevElement;
      (globalThis as Record<string, unknown>).HTMLIFrameElement = prevHTMLIFrameElement;
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    },
  };
}

function makeTransformSession(): TransformSession {
  return {
    active: true,
    layerId: 'layer-1',
    layerIds: ['layer-1'],
    mode: 'affine',
    x: 100,
    y: 100,
    width: 200,
    height: 150,
    rotation: 0,
    flipH: false,
    flipV: false,
    isSelection: false,
    bounds: { x: 100, y: 100, width: 200, height: 150 },
  };
}

describe('Backspace layer-clear & modal Transform lock', () => {
  let dom: ReturnType<typeof installMiniDom>;
  let root: Root | null = null;

  beforeEach(() => {
    dom = installMiniDom();
    shortcutManager.setOverrides({});
    toolStoreActions.selectTool('brush');
    uiStoreActions.updateAppSettings({ ...useUiStore.getState().appSettings, shortcuts: {} });
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root!.unmount();
      });
      root = null;
    }
    dom.cleanup();
  });

  it('Backspace clears active layer content instead of deleting the layer when there is no selection', () => {
    const onClearLayer = vi.fn();
    const onDeleteLayer = vi.fn();
    const onClearSelection = vi.fn();
    const isFalseRef = { current: false };

    act(() => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        <GlobalShortcutListener
          hasOpenDocument={true}
          dimensions={{ width: 800, height: 600, dpi: 300 }}
          layers={[]}
          activeLayer={undefined}
          activeLayerId="layer-1"
          selection={null}
          transformSession={null}
          textSession={null}
          activeAnimationTimeline={null}
          isSpaceDown={false}
          isHostModalOpen={false}
          isDrawingRef={isFalseRef}
          isSelectionPenDrawingRef={isFalseRef}
          handleUndo={() => {}}
          redo={() => {}}
          handleAddLayer={() => {}}
          handleTriggerOpenFile={() => {}}
          handleSave={() => {}}
          handleSaveAs={() => {}}
          duplicateLayer={() => {}}
          handleCutSelection={() => {}}
          handleCopySelection={() => {}}
          handleCopySelectedLayer={() => {}}
          handlePasteSelectedLayer={() => {}}
          handleMoveSelectionToNewLayer={() => {}}
          handleCopySelectionToNewLayer={() => {}}
          handleGroupSelectedLayers={() => {}}
          handleStartTransform={() => {}}
          handleSelectAll={() => {}}
          handleDeselect={() => {}}
          handleInvertSelection={() => {}}
          handleApplyReverseGradient={() => {}}
          handleOpenTonalModal={() => {}}
          handleUpdateAnimationTimeline={() => {}}
          handleAddAnimationCel={() => {}}
          toggleFlipHorizontal={() => {}}
          toggleFlipVertical={() => {}}
          handleClearSelection={onClearSelection}
          handleClearActiveLayer={onClearLayer}
          handleDeleteSelectedLayer={onDeleteLayer}
          handleCancelTransform={() => {}}
          handleCancelText={() => {}}
          handleApplyTransform={() => {}}
          handleProcessFile={() => {}}
          showToast={() => {}}
        />
      );
    });

    act(() => {
      dom.dispatchKeyDown({ key: 'Backspace', code: 'Backspace' });
    });

    expect(onClearLayer).toHaveBeenCalledTimes(1);
    expect(onDeleteLayer).not.toHaveBeenCalled();
    expect(onClearSelection).not.toHaveBeenCalled();
  });

  it('Clear Active Layer has its own shortcut that clears the whole layer even with a selection', () => {
    const onClearLayer = vi.fn();
    const onDeleteLayer = vi.fn();
    const onClearSelection = vi.fn();
    const isFalseRef = { current: false };

    uiStoreActions.updateAppSettings({
      ...useUiStore.getState().appSettings,
      shortcuts: { 'layer.clear': 'Ctrl+Shift+K' },
    });

    act(() => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        <GlobalShortcutListener
          hasOpenDocument={true}
          dimensions={{ width: 800, height: 600, dpi: 300 }}
          layers={[]}
          activeLayer={undefined}
          activeLayerId="layer-1"
          selection={{ x: 0, y: 0, width: 10, height: 10 } as unknown as CanvasSelection}
          transformSession={null}
          textSession={null}
          activeAnimationTimeline={null}
          isSpaceDown={false}
          isHostModalOpen={false}
          isDrawingRef={isFalseRef}
          isSelectionPenDrawingRef={isFalseRef}
          handleUndo={() => {}}
          redo={() => {}}
          handleAddLayer={() => {}}
          handleTriggerOpenFile={() => {}}
          handleSave={() => {}}
          handleSaveAs={() => {}}
          duplicateLayer={() => {}}
          handleCutSelection={() => {}}
          handleCopySelection={() => {}}
          handleCopySelectedLayer={() => {}}
          handlePasteSelectedLayer={() => {}}
          handleMoveSelectionToNewLayer={() => {}}
          handleCopySelectionToNewLayer={() => {}}
          handleGroupSelectedLayers={() => {}}
          handleStartTransform={() => {}}
          handleSelectAll={() => {}}
          handleDeselect={() => {}}
          handleInvertSelection={() => {}}
          handleApplyReverseGradient={() => {}}
          handleOpenTonalModal={() => {}}
          handleUpdateAnimationTimeline={() => {}}
          handleAddAnimationCel={() => {}}
          toggleFlipHorizontal={() => {}}
          toggleFlipVertical={() => {}}
          handleClearSelection={onClearSelection}
          handleClearActiveLayer={onClearLayer}
          handleDeleteSelectedLayer={onDeleteLayer}
          handleCancelTransform={() => {}}
          handleCancelText={() => {}}
          handleApplyTransform={() => {}}
          handleProcessFile={() => {}}
          showToast={() => {}}
        />
      );
    });

    act(() => {
      dom.dispatchKeyDown({ key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true });
    });

    expect(onClearLayer).toHaveBeenCalledTimes(1);
    expect(onDeleteLayer).not.toHaveBeenCalled();
    expect(onClearSelection).not.toHaveBeenCalled();
  });

  it('blocks tool-switching shortcuts while a Transform session is active, while keeping Undo and Zoom working', () => {
    const toasts: string[] = [];
    const onUndo = vi.fn();
    const onZoomIn = vi.fn();
    const isFalseRef = { current: false };
    const attentionEvents: Event[] = [];
    dom.win.addEventListener('ink:transform-attention', (e) => attentionEvents.push(e));

    toolStoreActions.selectTool('transform');

    act(() => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        <GlobalShortcutListener
          hasOpenDocument={true}
          dimensions={{ width: 800, height: 600, dpi: 300 }}
          layers={[]}
          activeLayer={undefined}
          activeLayerId="layer-1"
          selection={null}
          transformSession={makeTransformSession()}
          textSession={null}
          activeAnimationTimeline={null}
          isSpaceDown={false}
          isHostModalOpen={false}
          isDrawingRef={isFalseRef}
          isSelectionPenDrawingRef={isFalseRef}
          handleUndo={onUndo}
          redo={() => {}}
          handleAddLayer={() => {}}
          handleTriggerOpenFile={() => {}}
          handleSave={() => {}}
          handleSaveAs={() => {}}
          duplicateLayer={() => {}}
          handleCutSelection={() => {}}
          handleCopySelection={() => {}}
          handleCopySelectedLayer={() => {}}
          handlePasteSelectedLayer={() => {}}
          handleMoveSelectionToNewLayer={() => {}}
          handleCopySelectionToNewLayer={() => {}}
          handleGroupSelectedLayers={() => {}}
          handleStartTransform={() => {}}
          handleSelectAll={() => {}}
          handleDeselect={() => {}}
          handleInvertSelection={() => {}}
          handleApplyReverseGradient={() => {}}
          handleOpenTonalModal={() => {}}
          handleUpdateAnimationTimeline={() => {}}
          handleAddAnimationCel={() => {}}
          zoomIn={onZoomIn}
          toggleFlipHorizontal={() => {}}
          toggleFlipVertical={() => {}}
          handleClearSelection={() => {}}
          handleClearActiveLayer={() => {}}
          handleDeleteSelectedLayer={() => {}}
          handleCancelTransform={() => {}}
          handleCancelText={() => {}}
          handleApplyTransform={() => {}}
          handleProcessFile={() => {}}
          showToast={(msg) => toasts.push(msg)}
        />
      );
    });

    // Attempting to switch to Brush (B) or Eraser (E) is blocked during active Transform
    act(() => {
      dom.dispatchKeyDown({ key: 'b', code: 'KeyB' });
      dom.dispatchKeyDown({ key: 'e', code: 'KeyE' });
    });

    expect(useToolStore.getState().tool).toBe('transform');
    expect(toasts.length).toBeGreaterThanOrEqual(1);
    expect(toasts[0]).toContain('Finish or cancel the current transform first');
    expect(attentionEvents.length).toBeGreaterThanOrEqual(1);

    // Undo (Ctrl+Z) and Zoom In (Ctrl+=) remain allowed
    act(() => {
      dom.dispatchKeyDown({ key: 'z', code: 'KeyZ', ctrlKey: true });
      dom.dispatchKeyDown({ key: '=', code: 'Equal', ctrlKey: true });
    });

    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onZoomIn).toHaveBeenCalledTimes(1);
  });

  it('ToolOptionsBar renders Apply and Cancel controls when Transform is active', () => {
    const onApply = vi.fn();
    const onCancel = vi.fn();

    act(() => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        <ToolOptionsBar
          forceVisible={true}
          isTransformActive={true}
          onApplyTransform={onApply}
          onCancelTransform={onCancel}
        />
      );
    });

    const activeBar = dom.container.findByTestId('transform-active-options-bar');
    expect(activeBar).not.toBeNull();
    expect(dom.container.findByTestId('tool-options-bar-close')).toBeNull();

    const applyBtn = dom.container.findByTestId('options-bar-transform-apply');
    const cancelBtn = dom.container.findByTestId('options-bar-transform-cancel');
    expect(applyBtn).not.toBeNull();
    expect(cancelBtn).not.toBeNull();

    act(() => {
      applyBtn!.click();
      cancelBtn!.click();
    });

    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('Header keeps transform lock active without opacity-45 dimming', () => {
    const onTransformBlocked = vi.fn();

    act(() => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        <Header
          canUndo={false}
          canRedo={false}
          onUndo={() => {}}
          onRedo={() => {}}
          zoom={1}
          onZoomIn={() => {}}
          onZoomOut={() => {}}
          onResetZoom={() => {}}
          rotation={0}
          onResetRotation={() => {}}
          flipX={false}
          flipY={false}
          onToggleFlipHorizontal={() => {}}
          onToggleFlipVertical={() => {}}
          onResetViewFlip={() => {}}
          dimensions={{ width: 800, height: 600, dpi: 300 }}
          colorMode="color"
          menuSections={[]}
          hasOpenDocument={true}
          isTransformActive={true}
          onTransformBlocked={onTransformBlocked}
        />
      );
    });

    const headerEl = dom.container.children[0];
    expect(headerEl.getAttribute('data-transform-locked')).toBe('true');
    expect(headerEl.hasClassInSubtree('opacity-45')).toBe(false);

    const rightBtns = dom.container.findByTestId('header-right-buttons');
    expect(rightBtns).not.toBeNull();
    expect(rightBtns!.className).toContain('cursor-not-allowed');

    act(() => {
      rightBtns!.click();
    });

    expect(onTransformBlocked).toHaveBeenCalledTimes(1);
  });

  it('FloatingPanelWindow allows title-bar drag during Transform without opacity-45 while keeping body, buttons, double-click, and resize locked', () => {
    const onTransformBlocked = vi.fn();
    const onStartHeaderDrag = vi.fn();
    const onStartTabDrag = vi.fn();
    const toggleCollapsedSpy = vi
      .spyOn(workspaceStoreActions, 'toggleFloatingCollapsed')
      .mockImplementation(() => {});

    const panel: FloatingPanelState = {
      id: 'float-history-1',
      panelIds: ['history'],
      activePanelId: 'history',
      x: 120,
      y: 80,
      width: 240,
      height: 300,
      collapsed: false,
      zIndex: 1,
    };

    try {
      act(() => {
        root = createRoot(dom.container as unknown as Element);
        root.render(
          <FloatingPanelWindow
            panel={panel}
            isDragging={false}
            isDockTargetActive={false}
            isMergeTabTarget={false}
            renderPanelIcon={() => null}
            renderPanelBody={() => <button type="button" data-testid="history-step-btn">Step 1</button>}
            onStartHeaderDrag={onStartHeaderDrag}
            onStartTabDrag={onStartTabDrag}
            isTransformActive={true}
            onTransformBlocked={onTransformBlocked}
          />
        );
      });

      const floatingEl = dom.doc.body.findByTestId('floating-panel-history');
      expect(floatingEl).not.toBeNull();
      expect(floatingEl!.getAttribute('data-transform-locked')).toBe('true');
      expect(floatingEl!.hasClassInSubtree('opacity-45')).toBe(false);

      const headerEl = dom.doc.body.findByTestId('floating-header-history');
      expect(headerEl).not.toBeNull();
      expect(headerEl!.className).toContain('cursor-grab');

      // Dragging the title bar surface is allowed and does not fire onTransformBlocked
      act(() => {
        const pd = new Event('pointerdown', { bubbles: true, cancelable: true }) as Event &
          Record<string, unknown>;
        pd.button = 0;
        Object.defineProperty(pd, 'target', { value: headerEl, configurable: true });
        headerEl!.dispatchEvent(pd);
        headerEl!.click();
      });

      expect(onStartHeaderDrag).toHaveBeenCalledTimes(1);
      expect(onTransformBlocked).not.toHaveBeenCalled();

      // Double-clicking the title bar stays blocked (does not collapse)
      act(() => {
        const dbl = new Event('dblclick', { bubbles: true, cancelable: true });
        Object.defineProperty(dbl, 'target', { value: headerEl, configurable: true });
        headerEl!.dispatchEvent(dbl);
      });
      expect(toggleCollapsedSpy).not.toHaveBeenCalled();
      expect(onTransformBlocked).toHaveBeenCalledTimes(1);

      // Clicking inside the panel body is blocked
      const bodyBtn = dom.doc.body.findByTestId('history-step-btn');
      expect(bodyBtn).not.toBeNull();
      const bodyEl = dom.doc.body.findByTestId('floating-panel-body-history');
      expect(bodyEl!.className).toContain('cursor-not-allowed');
      act(() => {
        bodyBtn!.click();
      });
      expect(onTransformBlocked).toHaveBeenCalledTimes(2);

      // Title-bar buttons (e.g., Close) remain blocked
      const closeBtn = dom.doc.body.findByTestId('floating-close-btn-history');
      expect(closeBtn).not.toBeNull();
      act(() => {
        closeBtn!.click();
      });
      expect(onTransformBlocked).toHaveBeenCalledTimes(3);

      // Resize handles remain blocked
      const resizeRight = dom.doc.body.findByTestId('floating-resize-right-history');
      expect(resizeRight).not.toBeNull();
      expect(resizeRight!.className).toContain('cursor-not-allowed');
      act(() => {
        const pd = new Event('pointerdown', { bubbles: true, cancelable: true }) as Event &
          Record<string, unknown>;
        pd.button = 0;
        Object.defineProperty(pd, 'target', { value: resizeRight, configurable: true });
        resizeRight!.dispatchEvent(pd);
      });
      expect(onTransformBlocked).toHaveBeenCalledTimes(4);
    } finally {
      toggleCollapsedSpy.mockRestore();
    }
  });
});
