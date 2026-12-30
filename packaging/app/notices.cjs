'use strict';
/**
 * What the app says about itself, and when: the first screen, the weekly note, and what
 * the paid Team app adds. Kept in one place so the Mac, Windows and Linux apps say the same.
 */
const WELCOME_VERSION = 1; // raise it when the first screen says something new, and everyone sees it once more
const WEEK = 7 * 24 * 3600 * 1000;

/** Everything here is in Sentry Team. The free app is complete without it. */
const TEAM = {
    url: 'https://aoxendine3.github.io/xoras-sentry-team-site/',
    items: [
        { title: 'Watch many projects at once', text: 'One list of open findings across every project you choose, with what is new and what is fixed.' },
        { title: 'Give a finding an owner', text: 'Assign each one to a person and see what is still open.' },
        { title: 'Signed evidence', text: 'A record of scans and fixes that someone else can check offline, for a client or an audit.' },
        { title: 'Project rules', text: 'Set what must block a change in each project, and turn on the checks that enforce it.' },
        { title: 'Malware Shield', text: 'Looks through your projects for known signs of tampering, on this computer.' },
        { title: 'Live key check', text: 'Asks the company that issued a key if it still works. Off until you turn it on, and it asks you every time.' },
    ],
};

/** The note is due once a week, and never before the app has done something for the person. */
function noteDue(state, now = Date.now()) {
    if (!state.welcome || !state.lastScan) return false;
    const last = Date.parse((state.note || {}).shownAt || '');
    return !(last > now - WEEK && last <= now);
}

module.exports = { WELCOME_VERSION, TEAM, noteDue, WEEK };
