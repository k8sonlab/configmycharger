// Sends an old address on to the page its link names, keeping the query and the section it pointed to. A section in
// the link itself is where it goes when the address named none.

const to = new URL(document.querySelector('a')!.href);
to.search = location.search;
if (location.hash) to.hash = location.hash;
location.replace(to);
