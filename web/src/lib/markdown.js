import { Marked } from 'marked';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';

/**
 * Markdown for editing work item text. Azure DevOps keeps each long text field as HTML or as Markdown
 * (multilineFieldsFormat). An HTML field is edited as Markdown made from its HTML and saved back as HTML, so people
 * using Azure DevOps keep its rich text editor; a Markdown field is edited and saved as it is.
 */

// GitHub-flavoured, and a single line break stays a line break, as people type them.
const md = new Marked({ gfm: true, breaks: true });

/** Markdown as HTML (not yet sanitized: pass it through sanitize() to show it). */
export const toHtml = (text) => md.parse(text || '');

const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '_', strongDelimiter: '**', br: '' });
// Tables (with a heading row; others are kept as HTML) and strikethrough.
td.use(gfm);
// Underline and the like have no Markdown: kept as HTML, which Markdown allows.
td.keep(['u', 'sub', 'sup', 'mark']);
// List items take one space after the marker ("- item", "1. item"), and what wraps under one lines up with its text.
td.addRule('listItem', {
  filter: 'li',
  replacement(content, node, options) {
    const list = node.parentNode;
    const prefix = list.nodeName === 'OL' ? `${Number(list.getAttribute('start') || 1) + Array.prototype.indexOf.call(list.children, node)}. ` : `${options.bulletListMarker} `;
    const body = content.replace(/^\n+/, '').replace(/\n+$/, '\n').replace(/\n/gm, `\n${' '.repeat(prefix.length)}`);
    return prefix + body.trimEnd() + (node.nextSibling ? '\n' : '');
  },
});
// Strikethrough as ~~two~~, the way people know it.
td.addRule('strikethrough', { filter: ['del', 's', 'strike'], replacement: (c) => `~~${c}~~` });
// An @mention only works as Azure DevOps wrote it.
td.addRule('mention', { filter: (n) => n.nodeName === 'A' && n.hasAttribute('data-vss-mention'), replacement: (_c, n) => n.outerHTML });

/**
 * Lighter escaping than turndown's: only what would otherwise turn into formatting, so file names (some_file.sql),
 * paths (C:\temp) and prices (~$5) read as typed.
 */
td.escape = (s) =>
  s
    .replace(/\\(?=[!-/:-@[-`{-~])/g, '\\\\')
    .replace(/[`[\]]/g, '\\$&')
    // A lone * between spaces (5 * 3) or a lone ~ (~$5) stays as it is.
    .replace(/(?<=\S)\*|\*(?=\S)/g, '\\*')
    .replace(/~/g, (m, i, all) => (all.indexOf('~', i + 1) > -1 || (i > 0 && all.lastIndexOf('~', i - 1) > -1) ? '\\~' : m))
    .replace(/(^|[^A-Za-z0-9])_|_(?=[^A-Za-z0-9]|$)/g, (m) => m.replace('_', '\\_'))
    .replace(/<(?=[A-Za-z/!])/g, '\\<')
    .replace(/^(\s*)([#>+-])(?=\s|$)/gm, '$1\\$2')
    .replace(/^(\s*)(\d+)([.)])(?=\s|$)/gm, '$1$2\\$3')
    .replace(/^(\s*)(=+|-+)\s*$/gm, '$1\\$2');

/** HTML as Markdown to edit. */
export const toMarkdown = (html) => (html ? td.turndown(html).replace(/\n{3,}/g, '\n\n').trim() : '');

/** Whether saving this HTML as Markdown loses formatting Markdown can't hold: colors, highlights, fonts, sizes. */
export const losesStyling = (html) => /<font\b|style\s*=\s*["'][^"']*(color|background|font)/i.test(html || '');
