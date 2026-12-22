// ==UserScript==
// @name         Panorama EDL URL Test Fix
// @namespace    https://github.com/tfindleton/userscripts/
// @homepageURL  https://github.com/tfindleton/userscripts/
// @version      1.0.0
// @description  Temporary PAN-OS 12.1.11-h1 fix for the EDL URL Test field.
// @match        https://pan.svpn.services/
// @run-at       document-idle
// @noframes
// @sandbox      raw
// @grant        none
// @downloadURL  https://raw.githubusercontent.com/tfindleton/userscripts/main/palo-alto-networks/edl-fix.js
// @updateURL    https://raw.githubusercontent.com/tfindleton/userscripts/main/palo-alto-networks/edl-fix.js
// ==/UserScript==

(() => {
    "use strict";

    // @match ignores the hash, so check the full URL on each view change.
    const target = "https://pan.svpn.services/#device::vsys1::device/troubleshooting";
    const selector = "input.x-form-text[id]";
    const patched = new Map();
    let observer;

    function isBroken(regex) {
        if (regex?.flags !== "" || typeof regex.source !== "string") return false;

        // Ext can receive literal control bytes or their hex/Unicode escapes.
        // Normalize only those three bytes before comparing the entire pattern.
        const source = regex.source.replace(/\\(?:x|u00)(01|1[fF]|7[fF])/g,
            (_, hex) => String.fromCharCode(parseInt(hex, 16)));
        return source === "^(http|https|HTTP|HTTPS):\\/\\/[^\x01-\x1F\x7F[:space:]]+$";
    }

    function isUrlTest(input, field) {
        const label = /^[\s*]*URL\s+Test[\s:*]*$/i;
        const labelledBy = input.getAttribute("aria-labelledby")?.split(/\s+/) ?? [];
        const item = input.closest(".x-form-item");
        const labels = [
            field.fieldLabel,
            field.getFieldLabel?.(),
            input.getAttribute("aria-label"),
            ...labelledBy.map(id => document.getElementById(id)?.textContent),
            ...Array.from(input.labels ?? [], el => el.textContent),
            item?.querySelectorAll("input").length === 1 ? item.querySelector("label")?.textContent : null,
        ].filter(text => typeof text === "string" && text.trim());

        if (labels.length) {
            return labels.some(text => label.test(text.replace(/<[^>]*>/g, "")));
        }

        // Some grid layouts render the caption separately from the input.
        let row = input.parentElement;
        for (let i = 0; row && i < 4; i++, row = row.parentElement) {
            if (row.querySelectorAll("input").length !== 1) break;
            if (row.textContent.trim()) return label.test(row.textContent);
        }
        return false;
    }

    function fix(input) {
        if (location.href !== target) return;
        const ext = window.Ext;
        if (typeof ext?.getCmp !== "function") return;

        // Ext 3 uses the component ID directly. Later versions add "-inputEl".
        let field = ext.getCmp(input.id);
        if (!field && input.id.endsWith("-inputEl")) {
            field = ext.getCmp(input.id.replace(/-inputEl$/, ""));
            if (field?.inputEl?.dom !== input) return;
        }
        const original = field?.regex;
        if (!isBroken(original) || !isUrlTest(input, field)) return;

        // JavaScript treats the first ] in [:space:] as the end of the class.
        const corrected = new RegExp(original.source.replace("[:space:]", "\\s"));
        const message = field.regexText;
        const updated = typeof message === "string"
            ? message.replace("[:space:]", "\\s")
            : message;

        patched.set(field, { original, corrected, message, updated });
        field.regex = corrected;
        if (updated !== message) field.regexText = updated;
        console.info("[Panorama EDL] URL Test validator corrected.");
        if (input.value) field.validate?.();
    }

    function scan(root) {
        if (root.matches?.(selector)) fix(root);
        root.querySelectorAll?.(selector).forEach(fix);
    }

    function onInput(event) {
        if (event.target.matches?.(selector)) fix(event.target);
    }

    function syncRoute() {
        if (location.href === target) {
            if (observer) return;
            // Ext may render a prefilled field after navigation, before any input.
            observer = new MutationObserver(records => {
                for (const record of records) record.addedNodes.forEach(scan);
            });
            observer.observe(document.body, { childList: true, subtree: true });
            document.addEventListener("focusin", onInput, true);
            document.addEventListener("input", onInput, true);
            scan(document);
            return;
        }

        if (!observer) return;
        observer.disconnect();
        observer = null;
        document.removeEventListener("focusin", onInput, true);
        document.removeEventListener("input", onInput, true);

        // Restore cached fields on exit unless Panorama changed the validator.
        for (const [field, saved] of patched) {
            if (field.regex !== saved.corrected) continue;
            field.regex = saved.original;
            if (field.regexText === saved.updated && saved.updated !== saved.message) {
                field.regexText = saved.message;
            }
        }
        patched.clear();
    }

    window.addEventListener("hashchange", syncRoute);
    window.addEventListener("popstate", syncRoute);
    window.navigation?.addEventListener("currententrychange", syncRoute);
    syncRoute();
})();
