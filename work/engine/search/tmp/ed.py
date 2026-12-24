def ed(p,*rs):
    s=open(p).read()
    bad=[a for a,b in rs if s.count(a)!=1]
    for a in bad: print('NOT ONCE',p,s.count(a),a[:200])
    if bad: raise SystemExit(1)
    for a,b in rs: s=s.replace(a,b)
    open(p,'w').write(s)
M='engine/crates/owm-search/src/pack/mod.rs'
ed(M,
('''        let pass = self.session.borrow().pass;
        if let Some(c) = self.session.borrow().asked.get(&key) {
            // (asked again in the same pass it costs nothing)
            if c.counted.get() != pass {
                self.count(c);
            }
            return Ok(c.clone());
        }
''','''        let known = self.session.borrow().asked.get(&key).cloned();
        if let Some(found) = known {
            self.used(&found);
            return Ok(found);
        }
'''),
('''    /// The places that may have all the words, and whether those are all there are.
''','''    /// Notes that this pass has a question's places. (Asked again in the same pass they cost nothing.)
    fn used(&self, found: &Found) {
        let mut session = self.session.borrow_mut();
        if found.counted.replace(session.pass) != session.pass {
            self.worked(found.work);
            session.at_hand.extend(&found.at_hand);
        }
    }

    /// The places that may have all the words, and whether those are all there are.
'''),
('''        for i in 0..ask.words.len() {
            let mut own = forms.iter().filter(|f| f.0 == i);
            if own.try_fold(true, |all, (_, word, prefix)| Ok(all && self.is_nowhere(word, *prefix)?))? {
                let out = Rc::new(Found { places: Vec::new(), all: true, work: 0, counted: Cell::default() });
                self.session.borrow_mut().asked.insert(key, out.clone());
                return Ok(out);
            }
        }
''','''        let unsure = Pending::default();
        for i in 0..ask.words.len() {
            let mut own = forms.iter().filter(|f| f.0 == i);
            let nowhere = own.try_fold(true, |all, (_, word, prefix)| {
                Ok(all && unsure.now(self.is_nowhere(word, *prefix))?.unwrap_or(false))
            })?;
            if nowhere {
                let out = Rc::new(Found { all: true, ..Found::default() });
                self.session.borrow_mut().asked.insert(key, out.clone());
                return Ok(out);
            }
        }
'''),
('''        if ask.cells.is_some() {
            pending.now(self.around_here(ask, &forms, &mut lists))?;
        }
''','''        let mut at_hand = Vec::new();
        if ask.cells.is_some() {
            pending.now(self.around_here(ask, &forms, &mut lists, &mut at_hand))?;
        }
'''),
('''        out.dedup_by_key(|p| p.id);
        let all = match ask.one_in_name {''','''        out.dedup_by_key(|p| p.id);
        if out.is_empty() {
            // (because of a word that no place has? The answer may not depend on what is loaded)
            unsure.check()?;
        }
        let all = match ask.one_in_name {'''),
('''            false => whole.iter().any(|w| *w),
        };
        let work = lists.iter().map(|l| l.len() as u64).sum();
        self.work.set(self.work.get() + work);
        let out = Rc::new(Found { places: out, all, work, counted: Cell::new(pass) });
''','''            false => whole.iter().any(|w| *w),
        };
        let work = lists.iter().map(|l| l.len()).sum();
        let out = Rc::new(Found { places: out, all, work, at_hand, counted: Cell::default() });
        self.used(&out);
'''),
('''/// The places that have the words of a question.
struct Found {''','''/// The places that have the words of a question.
#[derive(Default)]
struct Found {'''),
('''    /// how many were looked at
    work: u64,
    /// for `S''','''    /// how many were looked at
    work: usize,
    /// for `S'''),
('''    /// No name and no address has the word, as far as what is loaded says.
''','''    /// No name and no address has the word.
'''),
('''        let known = |a: Answer<bool>| match a {
            Err(Stop::Miss) => Ok(None),
            a => a.map(Some),
        };
        let looked = known((|| {
''','''        let nowhere = (|| {
'''),
('''            Ok(true)
        })())?;
        let Some(nowhere) = looked else { return Ok(false) };
''','''            Ok(true)
        })()?;
'''),
('''    fn around_here(&self, ask: &Ask, forms: &[Form], lists: &mut Vec<Rc<Places>>) -> Answer<()> {
''','''    ///
    /// `at_hand`: the streets that came with their houses.
    fn around_here(
        &self,
        ask: &Ask,
        forms: &[Form],
        lists: &mut Vec<Rc<Places>>,
        at_hand: &mut Vec<u32>,
    ) -> Answer<()> {
'''),
('self.nearest_streets(ask, forms, &crowded, lists)','self.nearest_streets(ask, forms, &crowded, lists, at_hand)'),
('''        areas: &[(usize, Rc<Header>)],
        lists: &mut Vec<Rc<Places>>,
    ) -> Answer<()> {
''','''        areas: &[(usize, Rc<Header>)],
        lists: &mut Vec<Rc<Places>>,
        at_hand: &mut Vec<u32>,
    ) -> Answer<()> {
'''),
('''            let mut session = self.session.borrow_mut();
            let streets = sheet.streets.iter().filter_map(|s| session.by_id.get(&s.0).cloned()).collect();
            lists.push(Rc::new(streets));
            session.at_hand.extend(''','''            let session = self.session.borrow();
            let streets = sheet.streets.iter().filter_map(|s| session.by_id.get(&s.0).cloned()).collect();
            lists.push(Rc::new(streets));
            at_hand.extend('''),
('''                *count += words.iter().map(|w| w.places).sum::<u32>();''','''                *count = words.iter().fold(*count, |n, w| n.saturating_add(w.places));'''),
('''                count[*i] += b.about();
''','''                count[*i] = b.about().saturating_add(count[*i]);
'''),
('''            let mut names: u32 = meant[i].iter().map(|m| 1 << (2 * m.1.names)).sum();
            if known[i] != Typed::Unknown {
                names += pending.now(self.branch(t.word, t.typing))?.map_or(0, |b| b.about());''','''            let mut names = meant[i].iter().fold(0u32, |n, m| n.saturating_add(1 << (2 * m.1.names)));
            if known[i] != Typed::Unknown {
                let as_typed = pending.now(self.branch(t.word, t.typing))?;
                names = names.saturating_add(as_typed.map_or(0, |b| b.about()));'''),
('''                let points = area::points(&bytes, a).ok_or(Stop::Damaged)?;
                self.worked(points.len());
                let here = points.into_iter().filter(|p| inside(p.1, p.2));
                out.extend(here.map(|(id, lon, lat)|''','''                let here = points.iter().filter(|p| inside(p.1, p.2));
                out.extend(here.map(|&(id, lon, lat)|'''),
('''            if let Some(bytes) = pending.now(self.store.linked(self.pack.id, "areas", h.points))? {
''','''            if let Some(points) = pending.now(self.points_of(i, &h))? {
'''),
('''                self.worked(sheet.houses.len());
''','''                self.worked_once((true, *number), sheet.houses.len());
'''),
('''    fn header(&self, area: usize) -> Answer<Rc<Header>> {
''','''    /// Counts what a pass looks at again and again once.
    fn worked_once(&self, what: (bool, u32), n: usize) {
        if self.session.borrow_mut().counted.insert(what) {
            self.worked(n);
        }
    }

    fn header(&self, area: usize) -> Answer<Rc<Header>> {
'''),
('''    /// How the streets in an area's sheets begin.
''','''    /// Where an area's places are.
    fn points_of(&self, area: usize, h: &Header) -> Answer<Rc<Vec<(u32, i32, i32)>>> {
        let known = self.session.borrow().points.get(&area).cloned();
        let points = match known {
            Some(p) => p,
            None => {
                let bytes = self.store.linked(self.pack.id, "areas", h.points)?;
                let p = Rc::new(area::points(&bytes, &self.pack.areas[area]).ok_or(Stop::Damaged)?);
                self.session.borrow_mut().points.insert(area, p.clone());
                p
            }
        };
        self.worked_once((false, area as u32), points.len());
        Ok(points)
    }

    /// How the streets in an area's sheets begin.
'''),
('''        let sheets = count.div_ceil(n) as u32;
''','''        let sheets = count.div_ceil(n) as u32;
        if sheets > SHEETS {
            return Err(Stop::Damaged);
        }
'''),
('''/// Letters from which on an area's''','''/// Sheets of a street at most.
const SHEETS: u32 = 4096;

/// Letters from which on an area's'''),
# S3
('''        let pending = Pending::default();
        let mut lists = Vec::new();
        for (i, a) in self.pack.areas.iter().enumerate() {
''','''        let pending = Pending::default();
        let mut lists = Vec::new();
        // (without a tag that they must have, all places there are looked at)
        let wanted: Vec<&TagFilter> = tags.iter().filter(|t| t.kind != TagKind::Exclude).collect();
        let inside = |lon: i32, lat: i32| {
            let (x, y) = tile(model::dec_coord(lon), model::dec_coord(lat), cells.z);
            (cells.x.0..=cells.x.1).contains(&x) && (cells.y.0..=cells.y.1).contains(&y)
        };
        for (i, a) in self.pack.areas.iter().enumerate() {
'''),
('''            for t in tags {
                let (word, prefix)''','''            if wanted.is_empty() {
                let Some(h) = pending.now(self.header(i))? else { continue };
                let Some(points) = pending.now(self.points_of(i, &h))? else { continue };
                for (id, ..) in points.iter().filter(|p| inside(p.1, p.2)) {
                    lists.extend(pending.now(self.place(*id))?.flatten().map(|p| Rc::new(vec![p])));
                }
            }
            for t in &wanted {
                let (word, prefix)'''),
)
ed('engine/crates/owm-search/src/pack/houses.rs',
('''            s.houses = Some((first, all.try_into().ok()?));
''','''            s.houses = Some((first, all.try_into().ok().filter(|n| *n <= 1 << IN_SHEET)?));
'''))
ed('engine/crates/owm-search/src/pack/place.rs',
('''        p.houses = Some((r.varint()?, r.count()?.try_into().ok()?));''','''        p.houses = Some((r.varint()?, r.count()?.try_into().ok().filter(|n| *n <= 1 << IN_SHEET)?));'''))
