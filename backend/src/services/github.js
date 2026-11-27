'use strict';

const MAX_COMMITS_LISTED = 5;
const MAX_MESSAGE_LENGTH = 5000;
const MAX_FILES = 40;

function firstLine(text = '') {
  return String(text).split('\n')[0].trim();
}

function truncate(text, max = MAX_MESSAGE_LENGTH) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1).trimEnd()}…`;
}

function formatCommitSummary(commits = []) {
  if (!commits.length) return '';
  const lines = commits.slice(0, MAX_COMMITS_LISTED).map((commit) => {
    const message = firstLine(commit.message || commit.title || '');
    const author = commit.author?.name || commit.author?.username || '';
    return author ? `• ${message} (${author})` : `• ${message}`;
  });
  if (commits.length > MAX_COMMITS_LISTED) {
    lines.push(`… et ${commits.length - MAX_COMMITS_LISTED} autre(s) commit(s)`);
  }
  return lines.join('\n');
}

/** Liste dédupliquée des fichiers touchés par un push (pour le prompt IA). */
function collectFiles(commits = []) {
  const files = new Set();
  for (const commit of commits) {
    for (const key of ['added', 'modified', 'removed']) {
      const list = Array.isArray(commit[key]) ? commit[key] : [];
      for (const file of list) {
        if (files.size >= MAX_FILES) break;
        files.add(String(file));
      }
    }
  }
  return [...files];
}

/**
 * Remplace les variables {{clé}} d'un template. Les variables inconnues sont
 * remplacées par une chaîne vide, et les espaces superflus sont nettoyés.
 */
function renderTemplate(template, context) {
  if (!template) return '';
  const rendered = String(template).replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key) => {
    const value = context[key];
    return value === undefined || value === null ? '' : String(value);
  });
  return rendered
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function repoFullName(payload) {
  return payload?.repository?.full_name || payload?.repository?.name || 'inconnu/inconnu';
}

function repoUrl(payload) {
  return payload?.repository?.html_url || '';
}

/**
 * Normalise un événement GitHub en une « intention de publication ».
 * Retourne null si l'événement ne doit pas produire de post.
 */
function parseGithubEvent(eventName, payload) {
  if (!payload || typeof payload !== 'object') return null;

  if (eventName === 'ping') {
    return { kind: 'ping', repo: repoFullName(payload) };
  }

  if (eventName === 'push') {
    if (payload.deleted) return { kind: 'ignored', reason: 'branche supprimée' };
    if (payload.forced) return { kind: 'ignored', reason: 'push forcé' };
    const commits = Array.isArray(payload.commits) ? payload.commits : [];
    if (commits.length === 0) return { kind: 'ignored', reason: 'aucun commit' };

    const branch = String(payload.ref || '').replace('refs/heads/', '');
    const repo = repoFullName(payload);
    const compareUrl =
      payload.compare ||
      (payload.before && payload.after
        ? `${repoUrl(payload)}/compare/${payload.before}...${payload.after}`
        : payload.head_commit?.url || repoUrl(payload));

    const files = collectFiles(commits);
    const commitMessages = commits.map((c) => firstLine(c.message)).filter(Boolean);

    return {
      kind: 'post',
      eventType: 'push',
      repo,
      ref: branch,
      title: `${repo} · ${branch}`,
      link: compareUrl,
      dedupKey: `push:${repo}:${payload.after || payload.head_commit?.id || Date.now()}`,
      context: {
        repo,
        branch,
        pusher: payload.pusher?.name || payload.head_commit?.author?.name || 'un contributeur',
        commit_count: commits.length,
        commit_summary: formatCommitSummary(commits),
        commits: commitMessages.join('\n'),
        commit_messages: commitMessages,
        files,
        url: compareUrl,
        event: 'push',
      },
      raw: payload,
    };
  }

  if (eventName === 'release') {
    if (payload.action !== 'published') {
      return { kind: 'ignored', reason: `action release « ${payload.action} » non publiée` };
    }
    const release = payload.release || {};
    const repo = repoFullName(payload);
    const tag = release.tag_name || release.name || 'release';
    return {
      kind: 'post',
      eventType: 'release',
      repo,
      ref: tag,
      title: release.name || tag,
      link: release.html_url || `${repoUrl(payload)}/releases/tag/${tag}`,
      dedupKey: `release:${repo}:${tag}`,
      context: {
        repo,
        branch: tag,
        tag,
        release: release.name || tag,
        release_notes: truncate(release.body || '', 1200) || 'Nouvelle version disponible.',
        pusher: payload.sender?.login || 'un mainteneur',
        files: [],
        commit_messages: [],
        url: release.html_url || `${repoUrl(payload)}/releases/tag/${tag}`,
        event: 'release',
      },
      raw: payload,
    };
  }

  return { kind: 'ignored', reason: `événement « ${eventName} » non pris en charge` };
}

function buildPostContent({ template, context }) {
  const content = renderTemplate(template, context);
  return truncate(content);
}

module.exports = {
  parseGithubEvent,
  renderTemplate,
  buildPostContent,
  formatCommitSummary,
  collectFiles,
  truncate,
  MAX_MESSAGE_LENGTH,
};
