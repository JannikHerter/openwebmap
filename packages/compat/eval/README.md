# Real projects on our layer

`src/` promises that a site works on our map when only the address of its script changes. This folder
checks that with real, public projects. Their code isn't in this repository: they are other people's.

## What counts as "works" (fixed on 2026-12-24, before the first project was opened)

Each project is opened twice, with the same steps (its own buttons, a click on each kind of object):

- **before**: with a recorder in place of the maps script. It draws nothing, answers like the documented
  API and writes down what the page makes: maps, markers, windows, listeners, centre, zoom.
- **after**: with our script in its place. Nothing else is changed.

A project **works** when all of this is true in the run "after":

1. no error that wasn't there before, neither on the page nor in our layer, and no name of
   `google.maps` that the page asks for and we don't have;
2. as many maps, markers, windows, shapes and other objects as before. Where services answer (search,
   routes), their real answers replace the recorder's made-up ones: then the page must show them;
3. each visible map has drawn its base map, and is where the page put it (centre, zoom);
4. the page's steps work, and a click that opens an info window shows it with its content;
5. the picture looks as the project's code says it should. This one is judged by eye.

It **works partly** when the map and its objects are there and a side feature is missing (named in the
result), and **doesn't work** otherwise. Only "works" counts. Two things are counted next to it, never mixed in:
whether the project's place lies where our map has details (`regions.sh`), and whether the site's own
server or key was missing.

If fewer than about 30 of 50 work, "change one line" isn't true and the idea needs another shape.
20 more projects are kept aside. Nobody looks at what they call before the last run: their number is
the unbiased one.

## Running it

    node scripts/build.ts --mode eval      # the layer
    node eval/gateway.ts                   # our gateway as it would be when opened, on :18200
    eval/run.sh after 01,02                # the projects 01 and 02, in a container without network
    node eval/classes.ts chromium          # our own page that uses every class, like a visitor
node eval/gestures.ts [wheel|drag|hover|many|leave]   # gestures within limits, hover, 4,000 shapes, maps that come and go

The projects are untrusted code. They run in a container without network, with 3 GB and 2 CPUs and
nothing of the owner's mounted. Our gateway is reached over a Unix socket.
