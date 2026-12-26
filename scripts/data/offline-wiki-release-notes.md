Build files for the OpenWebMap Android app, not a version of the software: what Wikipedia and Wikidata
answered for the places of the offline regions, so that the next build asks only for what is new. The
workflow `offline-search.yml` replaces the file on each run, there is only this one release of it.

The file is a compressed SQLite database. Its table `extract` has the first sentences of Wikipedia
articles by their authors, shortened, under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). `key` is the language and title: the
article and its authors are at `https://<language>.wikipedia.org/wiki/<title>`. The table `entity` has
the article titles of [Wikidata](https://www.wikidata.org/) items (CC0). `fetched` is the time of the request.
