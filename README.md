# chalkbored-lessons-2

Second file host for ChalkBored's lessons. The first host, chalkbored-lessons, is close to
Cloudflare's 20,000-file limit for one Worker, so newer large games live here.

This Worker has no public address. chalkbored-lessons sends every request for `/LESSONS/Module-*`
here through a service binding, so these lessons load from the same two addresses as all the others
(and keep the same saves).

Deploy: `node list-files.mjs && npx wrangler deploy`, then deploy chalkbored-lessons if its routing changed.
Real names for the code-named folders are in the main repo's LESSONS/README.md.
