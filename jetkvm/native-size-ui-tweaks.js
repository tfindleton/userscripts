// ==UserScript==
// @name         JetKVM Native Size and UI Tweaks
// @namespace    https://jetkvm.com/
// @version      1.0.1
// @description  Sharp 1:1 video, Fit/Stretch, hide UI, movable controls, and a native-sized popup.
// @match        http://10.0.0.195/*
// @match        https://10.0.0.195/*
// @run-at       document-idle
// @grant        none
// @downloadURL  https://raw.githubusercontent.com/tfindleton/userscripts/refs/heads/main/jetkvm/native-size-ui-tweaks.js
// @updateURL    https://raw.githubusercontent.com/tfindleton/userscripts/refs/heads/main/jetkvm/native-size-ui-tweaks.js
// ==/UserScript==

/*
 * Tailored to the JetKVM DOM supplied from http://10.0.0.195/.
 *
 * 1:1 maps each source-video pixel to one physical display pixel when
 * space allows. On a high-DPI display, this requires accounting for
 * window.devicePixelRatio.
 *
 * Firefox normally blocks resizing an existing regular browser tab.
 * "New window" opens a popup with approximately the needed viewport
 * dimensions. Its exact size is subject to Firefox and screen limits.
 *
 * Install in Violentmonkey/Tampermonkey. Disable the original
 * JetKVM Tweaks extension or any previous copy of this userscript
 * to avoid competing CSS rules.
 */

(() => {
    'use strict';

    const STORAGE_KEY = 'jetkvm-native-tweaks-v2';
    const POPUP_NAME = 'jetkvm_native_size_popup';
    const MODES = new Set(['native', 'fit', 'stretch']);

    function loadSettings() {
        try {
            return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {};
        } catch {
            return {};
        }
    }

    const stored = loadSettings();
    const settings = {
        mode: MODES.has(stored.mode) ? stored.mode : 'native',
        hideUi: Boolean(stored.hideUi),
        collapsed: Boolean(stored.collapsed),
        position: stored.position || null,
    };

    // A popup created by "New window" starts as an uncluttered 1:1 viewer.
    // This override applies only to the popup and can be toggled afterward.
    if (window.name === POPUP_NAME) {
        settings.mode = 'native';
        settings.hideUi = true;
    }

    let video = null;
    let videoParent = null;
    let layoutElements = new Map();
    const resizeObserver = new ResizeObserver(applySizing);
    let toolbar = null;
    let toolbarRoot = null;
    let mutationPending = false;
    let noticeTimer = 0;

    function saveSettings() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
        } catch {
            // The viewer continues to work if browser storage is unavailable.
        }
    }

    function setClass(element, className, enabled = true) {
        if (element && element.classList.contains(className) !== enabled) {
            element.classList.toggle(className, enabled);
        }
    }

    function findVideo() {
        const candidates = [...document.querySelectorAll('#root video')];
        return candidates.find(item => item.videoWidth > 0) ||
            candidates.find(item => item.autoplay) ||
            candidates[0] ||
            null;
    }

    function findAncestor(element, className) {
        for (let node = element; node; node = node.parentElement) {
            if (node.classList?.contains(className)) {
                return node;
            }
        }
        return null;
    }

    function markLayout() {
        // Supplied DOM:
        // grid-rows-(--grid-headerBody): [header, viewer]
        // grid-rows-(--grid-layout):     [actions, video area, status]
        const outerGrid = findAncestor(video, 'grid-rows-(--grid-headerBody)');
        const innerGrid = findAncestor(video, 'grid-rows-(--grid-layout)');
        const videoStage = video?.parentElement?.parentElement;
        const currentLayout = new Map([
            ['jkt-outer-grid', outerGrid],
            ['jkt-header', outerGrid?.firstElementChild],
            ['jkt-inner-grid', innerGrid],
            ['jkt-actions', innerGrid?.firstElementChild],
            ['jkt-footer', innerGrid?.lastElementChild],
            ['jkt-stage', videoStage?.classList.contains('mx-4') ? videoStage : null],
        ]);

        // Restore the previous layout when JetKVM replaces or removes the viewer.
        for (const [className, element] of currentLayout) {
            const previous = layoutElements.get(className);
            if (previous !== element) {
                setClass(previous, className, false);
            }
            setClass(element, className);
        }
        layoutElements = currentLayout;

        setClass(document.body, 'jkt-hide-ui', Boolean(video) && settings.hideUi);
    }

    function injectStyles() {
        if (document.getElementById('jkt-tweaks-style')) {
            return;
        }

        const style = document.createElement('style');
        style.id = 'jkt-tweaks-style';
        style.textContent = `
            video.jkt-stream.jkt-native {
                width: var(--jkt-native-width, 100%) !important;
                height: var(--jkt-native-height, 100%) !important;
                max-width: 100% !important;
                max-height: 100% !important;
                min-width: 0 !important;
                min-height: 0 !important;
                flex: none !important;
                object-fit: contain !important;
            }
            video.jkt-stream.jkt-fit,
            video.jkt-stream.jkt-stretch {
                width: 100% !important;
                height: 100% !important;
                min-width: 0 !important;
                min-height: 0 !important;
                flex: none !important;
            }
            video.jkt-stream.jkt-fit {
                object-fit: contain !important;
            }
            video.jkt-stream.jkt-stretch {
                object-fit: fill !important;
            }
            video.jkt-stream {
                transition: none !important;
                animation: none !important;
            }

            body.jkt-hide-ui .jkt-header,
            body.jkt-hide-ui .jkt-actions,
            body.jkt-hide-ui .jkt-footer {
                display: none !important;
            }
            body.jkt-hide-ui .jkt-outer-grid,
            body.jkt-hide-ui .jkt-inner-grid {
                grid-template-rows: minmax(0, 1fr) !important;
            }
            body.jkt-hide-ui .jkt-stage {
                margin: 0 !important;
            }
        `;
        (document.head || document.documentElement).appendChild(style);
    }

    function nativeDimensions() {
        if (!video?.videoWidth || !video?.videoHeight) {
            return null;
        }

        const dpr = Math.max(0.1, window.devicePixelRatio || 1);
        return {
            streamWidth: video.videoWidth,
            streamHeight: video.videoHeight,
            cssWidth: video.videoWidth / dpr,
            cssHeight: video.videoHeight / dpr,
        };
    }

    function applySizing() {
        if (!video) {
            return;
        }

        setClass(video, 'jkt-stream');
        for (const mode of MODES) {
            setClass(video, `jkt-${mode}`, mode === settings.mode);
        }

        const native = nativeDimensions();
        const status = toolbarRoot?.getElementById('jkt-video-status');
        const popupButton = toolbarRoot?.getElementById('jkt-popup');
        if (popupButton) {
            popupButton.disabled = !native;
        }

        if (!native) {
            video.style.removeProperty('--jkt-native-width');
            video.style.removeProperty('--jkt-native-height');
            if (status) {
                status.textContent = 'Waiting for video resolution';
            }
            return;
        }

        if (settings.mode === 'native') {
            const bounds = video.parentElement?.getBoundingClientRect();
            const availableWidth = bounds?.width || window.innerWidth;
            const availableHeight = bounds?.height || window.innerHeight;

            // Never upscale. Preserve aspect ratio when space is insufficient.
            const scale = Math.min(
                1,
                availableWidth / native.cssWidth,
                availableHeight / native.cssHeight,
            );

            video.style.setProperty(
                '--jkt-native-width',
                `${native.cssWidth * scale}px`,
            );
            video.style.setProperty(
                '--jkt-native-height',
                `${native.cssHeight * scale}px`,
            );

            if (status) {
                const percent = Math.round(scale * 100);
                status.textContent =
                    `${native.streamWidth} × ${native.streamHeight} · ${percent}% pixel size`;
            }
        } else if (status) {
            status.textContent =
                `${native.streamWidth} × ${native.streamHeight} · ${settings.mode}`;
        }
    }

    function notify(message) {
        const target = toolbarRoot?.getElementById('jkt-notice');
        if (!target) {
            return;
        }

        target.textContent = message;
        target.hidden = false;
        clearTimeout(noticeTimer);
        noticeTimer = window.setTimeout(() => {
            target.hidden = true;
            restoreToolbarPosition();
        }, 6000);
        restoreToolbarPosition();
    }

    function updateToolbar() {
        if (!toolbarRoot) {
            return;
        }

        for (const button of toolbarRoot.querySelectorAll('[data-mode]')) {
            const selected = button.dataset.mode === settings.mode;
            button.classList.toggle('selected', selected);
            button.setAttribute('aria-pressed', String(selected));
        }

        const uiButton = toolbarRoot.getElementById('jkt-toggle-ui');
        uiButton.textContent = settings.hideUi ? 'Show UI' : 'Hide UI';
        uiButton.setAttribute('aria-pressed', String(settings.hideUi));

        const body = toolbarRoot.getElementById('jkt-toolbar-body');
        body.hidden = settings.collapsed;
        setClass(toolbarRoot.querySelector('.panel'), 'collapsed', settings.collapsed);
        const collapse = toolbarRoot.getElementById('jkt-collapse');
        collapse.title = settings.collapsed ? 'Open JetKVM Tweaks (drag to move)' : 'Collapse controls';
        collapse.setAttribute('aria-label', settings.collapsed ? 'Open JetKVM Tweaks' : collapse.title);
        collapse.setAttribute('aria-expanded', String(!settings.collapsed));
    }

    function setMode(mode) {
        if (!MODES.has(mode)) {
            return;
        }

        settings.mode = mode;
        saveSettings();
        updateToolbar();
        applySizing();

        if (mode === 'stretch') {
            notify('Stretch distorts the aspect ratio. Use 1:1 for sharp text.');
        }
    }

    function setHideUi(hidden) {
        settings.hideUi = hidden;
        saveSettings();
        markLayout();
        updateToolbar();
        applySizing();
    }

    function popupViewportSize() {
        const native = nativeDimensions();
        if (!native) {
            return null;
        }

        // Window feature "width" and "height" refer to the content area.
        // Reserve room for Firefox window decorations / OS taskbar.
        const browserWidth = Math.max(12, window.outerWidth - window.innerWidth);
        const browserHeight = Math.max(80, window.outerHeight - window.innerHeight);
        const availableWidth = Math.max(
            320,
            (screen.availWidth || screen.width) - browserWidth,
        );
        const availableHeight = Math.max(
            240,
            (screen.availHeight || screen.height) - browserHeight,
        );

        const scale = Math.min(
            1,
            availableWidth / native.cssWidth,
            availableHeight / native.cssHeight,
        );

        return {
            width: Math.max(320, Math.ceil(native.cssWidth * scale)),
            height: Math.max(240, Math.ceil(native.cssHeight * scale)),
        };
    }

    function openNativePopup() {
        const viewport = popupViewportSize();
        if (!viewport) {
            notify('Connect the video stream before opening the popup.');
            return;
        }

        const left = Math.round(
            window.screenX + (window.outerWidth - viewport.width) / 2,
        );
        const top = Math.round(
            window.screenY + (window.outerHeight - viewport.height) / 2,
        );

        const features = [
            'popup=yes',
            'resizable=yes',
            'scrollbars=no',
            `width=${viewport.width}`,
            `height=${viewport.height}`,
            `left=${left}`,
            `top=${top}`,
        ].join(',');

        // Must run directly in the click handler for Firefox's popup policy.
        let opened;
        try {
            opened = window.open(location.href, POPUP_NAME, features);
        } catch {
            notify(`Could not open a new window. Check popup permissions for ${location.host}.`);
            return;
        }
        if (!opened) {
            notify(`Popup blocked. Allow popups for ${location.host}.`);
            return;
        }

        opened.focus();
        notify('Native-sized viewer opened. Close the original tab if unused.');
    }

    function restoreToolbarPosition() {
        if (!toolbar || toolbar.hidden) {
            return;
        }

        const pos = settings.position;
        if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
            return;
        }

        const rect = toolbar.getBoundingClientRect();
        toolbar.style.right = 'auto';
        toolbar.style.bottom = 'auto';
        toolbar.style.left =
            `${Math.max(0, Math.min(pos.x, window.innerWidth - rect.width))}px`;
        toolbar.style.top =
            `${Math.max(0, Math.min(pos.y, window.innerHeight - rect.height))}px`;
    }

    function createToolbar() {
        if (toolbar || !document.body) {
            return;
        }

        toolbar = document.createElement('div');
        toolbar.id = 'jkt-tweaks-toolbar';
        Object.assign(toolbar.style, {
            position: 'fixed',
            right: '12px',
            bottom: '12px',
            zIndex: '2147483647',
            pointerEvents: 'auto',
        });

        toolbarRoot = toolbar.attachShadow({ mode: 'open' });
        toolbarRoot.innerHTML = `
            <style>
                :host {
                    color: #e2e8f0;
                    font: 12px system-ui, sans-serif;
                }
                .panel {
                    width: min(248px, calc(100vw - 24px));
                    padding: 8px;
                    box-sizing: border-box;
                    border: 1px solid #475569;
                    border-radius: 8px;
                    background: rgba(15, 23, 42, 0.96);
                    box-shadow: 0 4px 18px rgba(0, 0, 0, 0.3);
                    user-select: none;
                }
                .header {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 8px;
                    cursor: move;
                    touch-action: none;
                    font-weight: 600;
                }
                .controls {
                    margin-top: 8px;
                    display: flex;
                    gap: 4px;
                }
                button {
                    flex: 1;
                    min-width: 0;
                    padding: 5px 4px;
                    border: 1px solid #64748b;
                    border-radius: 4px;
                    background: #334155;
                    color: #f8fafc;
                    cursor: pointer;
                    font: inherit;
                }
                button:hover:not(:disabled) { background: #475569; }
                button:disabled { opacity: 0.5; cursor: not-allowed; }
                button.selected {
                    background: #1d4ed8;
                    border-color: #93c5fd;
                }
                button:focus-visible {
                    outline: 2px solid #93c5fd;
                    outline-offset: 1px;
                }
                #jkt-collapse {
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    flex: none;
                    width: 23px;
                    padding: 2px;
                }
                .restore-icon { display: none; }
                .panel.collapsed {
                    width: 36px;
                    padding: 0;
                }
                .collapsed .header { gap: 0; }
                .collapsed .toolbar-title,
                .collapsed .collapse-symbol { display: none; }
                .collapsed #jkt-collapse {
                    width: 34px;
                    height: 34px;
                    padding: 7px;
                    border: 0;
                    border-radius: 7px;
                    background: transparent;
                    cursor: grab;
                }
                .collapsed #jkt-collapse:hover { background: #334155; }
                .collapsed #jkt-collapse:active { cursor: grabbing; }
                .collapsed .restore-icon {
                    display: block;
                    width: 18px;
                    height: 18px;
                }
                .status {
                    padding-top: 8px;
                    font-size: 11px;
                    color: #cbd5e1;
                }
                .notice {
                    padding-top: 6px;
                    font-size: 11px;
                    color: #fde68a;
                }
                [hidden] { display: none !important; }
            </style>
            <div class="panel">
                <div class="header" id="jkt-drag-handle">
                    <span class="toolbar-title">JetKVM Tweaks</span>
                    <button type="button" id="jkt-collapse" aria-controls="jkt-toolbar-body" title="Collapse controls">
                        <span class="collapse-symbol" aria-hidden="true">−</span>
                        <svg class="restore-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
                            <rect x="3" y="4" width="18" height="13" rx="2"></rect>
                            <path d="M12 17v4M8 21h8"></path>
                        </svg>
                    </button>
                </div>
                <div id="jkt-toolbar-body">
                    <div class="controls" role="group" aria-label="Video scaling">
                        <button type="button" data-mode="native" title="Never upscale the stream">1:1</button>
                        <button type="button" data-mode="fit" title="Fit without distortion">Fit</button>
                        <button type="button" data-mode="stretch" title="Fill the available region">Stretch</button>
                    </div>
                    <div class="controls">
                        <button type="button" id="jkt-toggle-ui">Hide UI</button>
                        <button type="button" id="jkt-popup" title="Open a native-sized, UI-free popup">New window</button>
                    </div>
                    <div class="status" id="jkt-video-status">Waiting for video</div>
                    <div class="notice" id="jkt-notice" role="status" hidden></div>
                </div>
            </div>
        `;

        document.body.appendChild(toolbar);

        let suppressClick = false;
        toolbarRoot.addEventListener('click', event => {
            const button = event.target.closest('button');
            if (!button) {
                return;
            }

            event.stopPropagation();

            // A drag can end with a click; keep the icon collapsed in that case.
            if (suppressClick && event.detail > 0) {
                suppressClick = false;
                event.preventDefault();
                return;
            }
            suppressClick = false;

            if (button.dataset.mode) {
                setMode(button.dataset.mode);
            } else if (button.id === 'jkt-toggle-ui') {
                setHideUi(!settings.hideUi);
            } else if (button.id === 'jkt-popup') {
                openNativePopup();
            } else if (button.id === 'jkt-collapse') {
                settings.collapsed = !settings.collapsed;
                saveSettings();
                updateToolbar();
                restoreToolbarPosition();
            }
        });

        const dragHandle = toolbarRoot.getElementById('jkt-drag-handle');
        let drag = null;

        dragHandle.addEventListener('pointerdown', event => {
            const button = event.target.closest('button');
            if (event.button !== 0 || drag || (button && !settings.collapsed)) {
                return;
            }

            suppressClick = false;
            const rect = toolbar.getBoundingClientRect();
            drag = {
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                offsetX: event.clientX - rect.left,
                offsetY: event.clientY - rect.top,
                moved: false,
            };

            // Capture on the icon itself so a normal click still opens it.
            (button || dragHandle).setPointerCapture(event.pointerId);
            if (!button) {
                event.preventDefault();
            }
        });

        dragHandle.addEventListener('pointermove', event => {
            if (!drag || event.pointerId !== drag.pointerId) {
                return;
            }

            if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) {
                return;
            }
            drag.moved = true;

            const rect = toolbar.getBoundingClientRect();
            const x = Math.max(
                0,
                Math.min(event.clientX - drag.offsetX, window.innerWidth - rect.width),
            );
            const y = Math.max(
                0,
                Math.min(event.clientY - drag.offsetY, window.innerHeight - rect.height),
            );

            toolbar.style.left = `${x}px`;
            toolbar.style.top = `${y}px`;
            toolbar.style.right = 'auto';
            toolbar.style.bottom = 'auto';
        });

        function finishDrag(event) {
            if (!drag || event.pointerId !== drag.pointerId) {
                return;
            }

            const moved = drag.moved;
            drag = null;
            if (!moved) {
                return;
            }

            suppressClick = settings.collapsed;
            settings.position = {
                x: Number.parseFloat(toolbar.style.left),
                y: Number.parseFloat(toolbar.style.top),
            };
            saveSettings();
        }

        dragHandle.addEventListener('pointerup', finishDrag);
        dragHandle.addEventListener('pointercancel', finishDrag);
        dragHandle.addEventListener('lostpointercapture', finishDrag);

        // JetKVM listens for keyboard events. Do not forward toolbar keys.
        toolbar.addEventListener('keydown', event => event.stopPropagation());
        toolbar.addEventListener('keyup', event => event.stopPropagation());

        updateToolbar();
        restoreToolbarPosition();
    }

    function synchronize() {
        injectStyles();

        const currentVideo = findVideo();
        if (video !== currentVideo) {
            if (video) {
                video.removeEventListener('loadedmetadata', applySizing);
                video.removeEventListener('resize', applySizing);
                video.removeEventListener('emptied', applySizing);
                video.classList.remove('jkt-stream', ...[...MODES].map(mode => `jkt-${mode}`));
                video.style.removeProperty('--jkt-native-width');
                video.style.removeProperty('--jkt-native-height');
            }

            video = currentVideo;
            if (video) {
                video.addEventListener('loadedmetadata', applySizing);
                video.addEventListener('resize', applySizing);
                video.addEventListener('emptied', applySizing);
            }
        }

        // The same video element can be moved to a new container on navigation.
        const currentParent = video?.parentElement || null;
        if (videoParent !== currentParent) {
            resizeObserver.disconnect();
            videoParent = currentParent;
            if (videoParent) {
                resizeObserver.observe(videoParent);
            }
        }

        markLayout();
        if (video) {
            createToolbar();
        }
        if (toolbar) {
            const wasHidden = toolbar.hidden;
            toolbar.hidden = !video;
            if (wasHidden && video) {
                restoreToolbarPosition();
            }
        }
        applySizing();
    }

    function queueSynchronization() {
        if (mutationPending) {
            return;
        }

        mutationPending = true;
        requestAnimationFrame(() => {
            mutationPending = false;
            synchronize();
        });
    }

    // Observe outside #root so replacing the app root does not orphan the observer.
    const root = document.body || document.documentElement;
    const mutationObserver = new MutationObserver(queueSynchronization);

    mutationObserver.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class'],
    });

    window.addEventListener('resize', () => {
        applySizing();
        restoreToolbarPosition();
    });

    synchronize();
})();
