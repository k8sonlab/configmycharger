// Sends an old address on to the page its link names, keeping the query and the section it pointed to.

const to = document.querySelector('a')!.getAttribute('href')!;
location.replace(`${to}${location.search}${location.hash}`);
