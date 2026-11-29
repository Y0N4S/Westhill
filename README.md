# World Map Explorer

A drill-down map of the world: **world → country → region → (district) → city → neighbourhood**, and in Canada on down to
**postal code**.
Every level is a clickable shape. Hover to highlight, click to zoom in and center, Esc or the trail at the top to go back up.
Only the selected area and the parts it is made of are shown; everything else is cleared.
Country, region and city choices are drawn purely from the extracted shapes. Once you pick a neighbourhood
(or a town without neighbourhoods), its street map appears, cut to that area (with its postal codes on top in Canada).
Outside Canada, a city's neighbourhoods are loaded live from OpenStreetMap when the city opens.

At neighbourhood and postal-code level, **View in 3D** opens a 3D model of just that area: its street map is the floor
(cut to the area's shape, shaped by the real ground elevation) and its buildings stand at their mapped heights, each built procedurally by type (see *Procedural buildings and infrastructure* below), with procedurally grown trees, shrubs, grass and flowers in the map's green areas and along streets (see *Plants* below; the map has no individual trees, so they are representative), with address pins at postal-code level.
Drag to move, two fingers or right-drag to turn, pinch or scroll to zoom. The title bar always shows the place and its city; while walking, cycling or driving beyond the area
you opened, it follows where you are (neighbourhood and city from OpenStreetMap's Nominatim, looked up at most every
20 s and 300 m). The controls are laid out for desktops, tablets and phones, upright and on their side.
**Walk** switches to first person at eye height (1.7 m), keeping half a metre from walls, starting at the area's centre (on the nearest street if one
is close): WASD or arrows plus mouse look on a computer (Shift to run, Esc to stop); left thumb to walk and right thumb
to look on a phone. You can't walk through buildings.

**Streaming map while walking, cycling or driving** (`makeStreamer` in [`viewer/view3d.js`](viewer/view3d.js)): the
ground round you is cut into 320 m square chunks on a fixed grid, each with its own street-map floor, terrain,
buildings, roads, bridges and plants, built one at a time, so you can go on in any direction without reloading:
crossing out of the area you opened no longer loads the next neighbourhood. Which chunks load depends on where you
are, where you're heading and how fast: a point ahead of you (further at speed, up to 600 m) is loaded first, the
radius grows with speed (about 450 m walking, 1 km driving), and chunks well behind are cleared (at most 56 kept).
The fog sits at the edge of what's loaded; where the map under you isn't loaded yet you wait a moment ("Loading the
map round you"). The area you opened keeps its own floor; chunks fill in round it, and each floor draws only its own
roads and water. Navigation's Skip goes straight to the destination and the map loads there. To keep the game smooth,
a chunk is built in small steps over many frames (the map picture, its upload to the graphics card, buildings 80 at a
time, roads, plants), grown plants and their materials are shared by all chunks, plants far from the camera aren't
touched as you move, and the minimap draws small copies of the chunk maps.

The **walk, bike and car icons** on the right of the 3D view start that activity where you drag one onto the scene
(facing the way the camera looks), or from the area's centre when clicked; clicking the one in use stops. Walking is
first person; cycling and driving are **third person**, with the camera following behind ([`viewer/vehicles3d.js`](viewer/vehicles3d.js)):
a rider who pedals and leans into turns, or a car whose wheels turn and steer and whose body rolls in corners and
dips under braking. Both move like real vehicles (a bicycle model: the front wheels steer, the back ones follow, so
the turning circle depends on the wheelbase): W or ↑ to pedal or accelerate (bike 22 km/h, 36 with Shift; car 50 km/h,
90 with Shift), S or ↓ to brake (and, in the car, reverse), A/D or ←/→ to steer (less lock at speed, self-centring),
Space to stop hard. A car starts in the right-hand lane of the nearest street and keeps to drivable roads, sliding
along the kerb when it meets one; a bike can go anywhere open and slides along walls. Drag (or the right thumb on a
phone) to look round the vehicle, scroll to bring the camera closer or further; it swings back behind when you move
off, and pulls in where a building stands in the way. On a phone the left thumb is throttle and steering. Bikes and
cars carry on beyond the area like walking (the map streams round you).

**First or third person**: once walking, cycling or driving, the eye button under the icons (or **V**) switches the
view, kept separately for each way of travel (walking starts in first person, bike and car in third). Walking in
third person shows a figure that strides and swings its arms, seen over its shoulder; cycling in first person is the
view from the saddle with the bars and front wheel below; driving in first person is the driver's seat, looking out
over the bonnet. In first person on a bike or in a car the mouse (or right thumb) looks round, easing back ahead
as you move; in third person it orbits the bike or car, or turns the walker.

The **gear** under the three icons opens the control settings, which apply at once and are kept in the browser: mouse
and touch look sensitivity, inverted up/down look, walking speed, cycling and driving top speeds (shown in km/h),
steering sensitivity, collision bounce (from stopping dead to bouncy), camera distance and how tightly it follows (bike and car), field of view when walking, and the
minimap on or off; **Reset to defaults** puts them back.

**Navigation** ([`viewer/nav3d.js`](viewer/nav3d.js)): type any place or address, anywhere, in **Where to?** at the top
of the 3D view. Places in the area and the map's own towns, cities, regions and countries worldwide show as you type;
Enter also searches OpenStreetMap's [Nominatim](https://nominatim.org) worldwide, favouring places near you (Enter
again picks the first). Routes can be long (Toronto to Montreal: about 540 km); the band on the ground covers the
stretch round you. Picking one plans a route for the way
you're travelling (walking, cycling or driving; starting a walk if you weren't) with the
[FOSSGIS OSRM servers](https://routing.openstreetmap.de), shows it as a blue line on the minimap (an arrow on the rim
points to a destination beyond it) and a blue band on the ground, and guides you: the next turn and how far to it,
the distance and time left. Leaving the route, or switching between walking, bike and car, plans it again; within
20 m you've arrived. **Skip to destination** takes you straight there: while travelling to somewhere within about 40 km,
the map streams in round the destination; further (or not travelling), by opening the area at the destination (found from the map's own countries, regions, cities
and neighbourhoods) and carrying on there.
**End** stops navigating. Both services are free public ones on OpenStreetMap data, used once per search or route;
they receive only what you type and the map points of the route, nothing about you.

All shapes come from OpenStreetMap (the world levels via Overture Maps) and are stored as plain GeoJSON in
[`viewer/shapes/`](viewer/shapes).

**Sun, sky and night** ([`viewer/sky3d.js`](viewer/sky3d.js)): the sun is where it really is over the place right
now, worked out from the date, the time and the area's position, so walls facing it are lit and the light changes
through the day: warm golden hour, a pink sunset, blue dusk, then night under moonlight with the sky dark and some
windows and the shopfronts lit (more in offices than in homes; by the buildings' shader, so streamed areas light up
too). After dark the street lights come on, their lamps glowing and casting pools of warm light on the pavement
and road; the car's headlights and the bike's lamp light the way ahead (tail lights glow red); and the sky fills
with stars, with the moon where the moonlight comes from. **Time of day** in the settings fixes an hour of the place's own solar time instead (noon is when the sun is
highest); slide it right down for **live** again.

## Search

**Search** (top right, or press `/`) finds countries, regions, districts, cities and towns anywhere on the map as you
type, and opens the one you pick. **Enter** also looks for streets, addresses and any other place, worldwide, with
OpenStreetMap's [Nominatim](https://nominatim.org) (favouring results near where the map is); picking one drops a
pin there and opens the neighbourhood or town it's in. Enter again on the same words picks the first result. Places are found by any word of their name, with or without accents, and by their
English name (München: Munich); bigger places come first (by population where Overture has it, else by size). The
index is in `viewer/data/search/`, split by the first letters of each word so only a small file loads per search;
rebuild it after the data changes:

```powershell
python -P scripts/build_search.py viewer
```

## My places: home and work

**My places** (top right) sets your home and work ([`viewer/places.js`](viewer/places.js)). Type an exact address
("350 Victoria Street, Toronto") or a named building or business and it's kept as you typed it, found with Nominatim.
Type just a city, town, neighbourhood or street and a real address in it is picked for you, at random but made to look
like somewhere a person would actually live or work:

- **Home** is a numbered house or block inside residential land use on the map's tiles, away from shops and offices
  (or an unnumbered building on a named street, where houses aren't numbered). Blocks of 4 storeys or more get a flat
  number; a home on a high street is a flat above a shop.
- **Work** is a real named business or office (shops, offices, banks, clinics, schools, restaurants and so on, weighted
  by how many people they employ; not embassies), more often near the centre.
- Home and work are kept at a plausible commute: more than 300 m apart and within about 25 km (more in big regions).
- Every pick is checked with Nominatim's reverse lookup (it must sit on a real street) and written the way that country
  writes addresses: number before or after the street, postcode before or after the city, province or state codes
  ("Toronto, ON M6E 4T5", "75017 Paris", "Alter Wiesenweg 14, 13629 Berlin").

**Your day starts there:** opening the app (without a link to a place) puts you straight into 3D, walking out of
the door: at work in working hours (Monday to Friday, 9:00 to 17:00, your device's time), at home otherwise (or at
whichever one is set), with a greeting. A link to a place still opens that place.

**Commute in one tap:** in 3D, a blue **Go to work** or **Go home** button sits in the **Where to?** bar: home
when you're at work (or it's afternoon or evening), to work when you're at home (or on a weekday morning). Tapping
it picks the way to travel for the distance (walking under about 1.2 km, cycling under 4 km, driving further;
already on the bike or in the car, you stay in it), sets off from where you are (or from your door, if you weren't
travelling and it's in the area), plans the route and guides you there: "You've arrived at work", "You're home".
Home and Work in the Where to? list do the same.

**Pick another** draws again, **Show** flies there and **Clear** forgets it. Places are saved in your browser, and
in your account when signed in. In 3D, **Where to?** shows Home and Work as soon as you click into it, so you can
navigate to either.

## Procedural buildings and infrastructure

The 3D view classifies every building and way, then builds it with parametric generators, in the spirit of
[Polyfork](https://polyfork.dev/)'s model programs: each type has a parameter schema (ranges, weighted choices,
toggles), colourways and a facade or cross-section. What the map data says comes first; what it doesn't is picked
from the schema with a random sequence seeded by the building's position, so a place always looks the same. The
classification and the schemas are in [`viewer/classify3d.js`](viewer/classify3d.js), the generators in
[`viewer/buildings3d.js`](viewer/buildings3d.js) and [`viewer/infra3d.js`](viewer/infra3d.js). The map has heights,
footprints and road classes, not facades, roof shapes or lane counts, so the result is representative.

**Buildings**, classified from height, footprint (area, its best-fit rectangle), the land use it stands in and the
points of interest inside it:

| Type | When | Built with |
|---|---|---|
| Place of worship | a place of worship inside | steep gable, tall arched windows, tower with spire |
| Civic | school, hospital, library, town hall, ... | brick, ribbon windows, flat roof, parapet, plant |
| Shed or garage | under 45 m², up to 5 m | gable, flat or mono-pitch roof, ribbed cladding |
| Industrial | industrial land, or large and low | low-pitch, flat or sawtooth roof, strip windows, roller doors |
| Office | commercial land, 20 m and up | curtain wall with spandrels, set-back top, plant |
| Retail | retail/commercial land with shops, or large | shopfronts and sign band, parapet, rooftop units |
| Residential tower | 36 m and up | punched windows, balconies, set-back top, plant room |
| Shops with flats | shops inside, 7 m and up | shopfronts below, flats above |
| Detached house | up to 12 m and 320 m² | gable, hip or pyramid roof, eaves, chimney, siding |
| Row houses | long and narrow, up to 14 m | long gable or mansard, chimneys along the ridge, brick |
| Apartment block | everything else | flat roof, parapet, stair core, plant, balconies |
| Building part | raised parts | plain block |

Pitched roofs need a whole, nearly rectangular footprint; others get a flat roof (small houses a pyramid roof).
Windows, shopfronts, balconies, loading doors and wall finishes (siding, brick, ribbed metal) are drawn by the shader
from each type's facade table, so they cost no geometry; storeys follow the real height.

**Regions** (by country) are the colourways: wall and roof colours, wall finishes and building habits, applied on
top of each type:

| Region | Look |
|---|---|
| North America | brick and siding, shingle roofs (the types' own colours) |
| Latin America and the Caribbean | pastel stucco, terracotta roofs, many flat-roofed houses |
| France and Belgium | cream limestone, grey zinc and slate roofs, mansards on apartment blocks |
| Britain and Ireland | red brick, slate roofs |
| Netherlands and Denmark | dark brick, steep gables |
| Central Europe | pastel render, steep red tile roofs |
| Nordic countries | painted timber (Falun red, ochre, white), dark roofs |
| Mediterranean | stucco in sand and ochre, low terracotta hip roofs |
| Eastern Europe and Central Asia | panel blocks, coloured metal roofs |
| North Africa and the Middle East | sand and whitewash, flat roofs with parapets |
| Sub-Saharan Africa | rendered block in pastels, low corrugated metal roofs (grey, blue, green, rust) |
| South Asia | painted concrete in bright colours, flat roofs |
| East Asia | white and grey tile cladding, grey tile roofs |
| Southeast Asia | pastel render, orange tile and metal roofs |
| Australia and the Pacific | brick, steel roofs |

**Ways**, classified from the tiles' class, subclass, one-way, ramp, service and surface:

| Type | Cross-section and furniture |
|---|---|
| Motorway | 3 lanes each way at 3.7 m, shoulders, edge lines, dashed lane lines, concrete median barrier, guardrails, tall lights |
| Trunk, arterial, secondary | 2–4 lanes, edge lines, double centre line, sidewalks with curbs, cobra-head lights |
| Collector | 2 lanes, dashed centre line, sidewalks, cobra-head lights |
| Residential street | 2 narrow lanes, no lines, sidewalks, lantern posts |
| Service, parking aisle, track | single lane; tracks and unpaved surfaces in gravel |
| Footpath, pedestrian street, cycle path, steps | paving (cycle paths: centre line; steps: treads; pedestrian streets: lantern posts) |
| Railway, light rail | ballast bed, sleepers, rails |
| Tram | rails set in the street |

**Nothing stands on the roads.** The tiles give a road's class, not its width, so streets are fitted between the
buildings beside them: each ground-level road is cut into pieces of about 40 m, the distance from its centre line to
every nearby wall is measured (0 where a wall crosses it), and where that's less than the cross-section, the
sidewalks go first, then lane width, then lanes; where there's no room for a car (about 2.1 m clear each side of its
line) the street is left to walkers and cyclists. A building standing on the centre line of a street cars drive on is
a mapping error (passages under buildings are mapped as tunnels) and isn't built. Trees and shrubs keep clear of
roads, railways and bridges; street trees stand beyond the sidewalk; bridge piers shift along the bridge to stay off
roads, railways and paths underneath (in a river is fine), or are left out. Each part of the world (the area, a
chunk) keeps to its own stretch of road. Checked by sampling the space a car can take along every drivable road: no
building, trunk or pier in it (Paris 11th and Toronto's Old East York with chunks).

Centre lines are yellow in the Americas and white elsewhere. Markings, sidewalks and barriers stop short of junctions;
zebra crossings are painted where footpaths cross streets. Bridges are built by type: concrete parapets on hammerhead
piers for roads, steel through-trusses for railways, posts and handrails for footbridges. A deck follows the line between the
ground at its two ends, so it spans a valley level, and rises only where something passes underneath: water
(2.5 m clear), a path (3 m), a road (5 m) or a railway (5.5 m), plus the deck itself, with ramps no steeper than a
road (7%), path (10%) or railway (3%) allows, and comes down to meet the ground at its ends. Upper levels of stacked
interchanges go a storey higher.

### Plants

Trees, palms, shrubs, grass and flowers are grown procedurally ([`viewer/flora3d.js`](viewer/flora3d.js)) and placed
by [`viewer/nature3d.js`](viewer/nature3d.js). The approach follows open-source generators on GitHub,
[ez-tree](https://github.com/dgreenheck/ez-tree) (MIT), [proctree.js](https://github.com/supereggbert/proctree.js)
(BSD) and [three-grass-demo](https://github.com/James-Smyth/three-grass-demo) (MIT), reimplemented for this map
(no code copied). A seeded skeleton is grown first: a trunk, then branch levels, each with its own table of child
count, angle, start along the parent, length, taper, gnarliness and a pull up or down that bends thin branches most.
Children are spread evenly along the parent at shuffled angles. The skeleton is then meshed as tapered tubes with
low-poly leaf clumps (or conifer tiers, palm fronds, flame-shaped columns), and every vertex gets a sway weight for
the wind.

| Species | Form |
|---|---|
| Oak, maple, ash, plane tree, birch, willow (weeping) | branching broadleaf |
| Scots pine, umbrella pine | tall bare trunk, flat clumped crown |
| Spruce, fir, juniper | stacked drooping tiers |
| Cypress, poplar | narrow flame-shaped column |
| Olive | short gnarled trunk, grey-green crown |
| Umbrella acacia | spreading branches, flat top |
| Eucalyptus | tall pale trunk, sparse high crown |
| Tropical shade tree | wide dense crown |
| Palm, date palm | ringed curving trunk, arching fronds, dead fronds, fruit |
| Bush, dry-country bush | clustered clumps |

Which species grow depends on the **biome**, from the region and latitude: boreal (spruce, pine, birch), temperate
(oak, maple, ash, plane), Mediterranean (umbrella pine, cypress, olive, plane, palm), arid (date palm, olive, acacia),
highland savanna as in Addis Ababa or Nairobi (acacia, eucalyptus, shade trees, cypress), tropical (shade trees,
palms) and Australian (eucalyptus). Woods are dense, parks scattered, with grass and flowers on lawns and meadows;
some streets with sidewalks are lined with one species. Each species is grown in three variants, placed many times
turned, scaled and tinted; plants near the camera are drawn in full and far ones as a few simple clumps.

## People: friends, messages, voice and video calls

Signed-in users pick a name and username, find each other, send friend requests, message their friends (delivered
live) and make voice or video calls, from the **People** button on the map or in 3D.

Setup, once: in the Supabase dashboard open **SQL Editor → New query**, paste [`supabase/social.sql`](supabase/social.sql)
and run it. It creates the tables with row-level security: everyone signed in can search names, but only sees their
own friendships, messages and call signals, and messages and calls are only possible between friends.

New messages pop up in the corner of the page (click to open the chat); when the site isn't in view, they come as
system notifications once turned on in the People panel. Calls never take over the screen: an incoming call is a
small card with Accept and Decline, and a call in progress (with video, if it's a video call) stays in that card,
which can be dragged anywhere. Video calls show only the other person, not your own camera.

**Share view** (in a chat) invites a friend to follow what you see, live: the place you're on, the map camera and, in
3D, your overview camera or your walk. They accept or decline; while sharing, a bar shows who's following, with Stop
sharing (Leave on their side). The invitation goes through the friends-only signals table; the view itself is
broadcast on a Realtime channel named after a random session id that only the invited friends learn, and isn't stored.

Calls are peer to peer (WebRTC): the browsers exchange their call setup through Supabase, then audio and video go
directly between them, never through a server. Public STUN servers help them connect; on some strict networks (some
mobile carriers, company firewalls) a call needs a relay (TURN) server, which isn't set up, so the call can't connect.

## Run it

Needs [Node.js](https://nodejs.org/) (no packages to install).

```powershell
node scripts/serve.js 8080
```

Then open http://localhost:8080/. Opening `viewer/index.html` directly from disk won't work; the page needs to be served.

### Online

Every push to `main` publishes `viewer/` to GitHub Pages
(see [`.github/workflows/pages.yml`](.github/workflows/pages.yml)): https://y0n4s.github.io/Westhill/

The street map comes from local tiles in `viewer/tiles/canada.pmtiles` if they exist. (Canada only, so outside Canada no street map shows when they're used). Otherwise it's loaded online from [OpenFreeMap](https://openfreemap.org).

## Shapes

| Level | File | Source |
|---|---|---|
| Countries | `shapes/world/countries.geojson` | [Overture Maps](https://overturemaps.org) divisions (country, land), simplified for a light first load |
| Regions | `shapes/world/<CC>/regions.geojson` | Overture divisions (region) |
| Cities | `shapes/world/<CC>/<REGION>.geojson` | Overture divisions (locality), simplified to about 150 points across |
| Neighbourhoods (outside Canada) | live | OpenStreetMap via the [Overpass API](https://overpass-api.de): the admin areas or mapped place areas that best cover the city |
| Canada: provinces | `shapes/provinces.geojson` | OSM `boundary=administrative`, `admin_level=4` |
| Canada: cities | `shapes/cities/<PROV>.geojson` | The admin boundary named like the city/town/village inside it (any admin level), plus other municipalities (`admin_level=8`) |
| Canada: neighbourhoods | `shapes/neighbourhoods/<PROV>/<city>.geojson` | Finer admin boundaries inside a city where they exist. Otherwise, approximate tiles around OSM neighbourhood points. "Rest of …" covers gaps between official districts. |
| Canada: postal codes | `shapes/postcodes/<PROV>/<city>.geojson` | **Approximate**: the area nearest each postal code's mapped addresses, clipped to its neighbourhood (Canada Post boundaries aren't open data) |

Addresses per postal code are in `viewer/data/addr/<first 3 characters>.json`.

Coverage depends on OpenStreetMap: 97,779 postal codes and about 713,000 addresses are mapped. Places with no postal codes in OSM have none here.

## Rebuild the data

Data files are stored gzip-compressed (`*.geojson.gz`, `*.json.gz`) and unpacked by the app in the browser, which
keeps the published site small (about 230 MB instead of 820 MB).

World levels (needs `pip install duckdb shapely`; reads only the needed parts of the Overture release over the
internet):

```powershell
python -P scripts/extract_world.py build viewer                 # everything
python -P scripts/extract_world.py build viewer --only ET,KE    # just these countries (seconds)
```

The first run downloads the data (about 5 minutes) and simplifies every shape (10–30 minutes); the simplified shapes
are cached in `build/`, so later runs only redo the rules and files: a few minutes for the world, using all processor
cores (`--jobs N` to use fewer), or seconds with `--only`. `--resimplify` rebuilds the cache.

The extraction fills obviously missing pieces by fixed rules (each run prints how often each applied):

1. **Uncovered parts of a country** (no region covers them, e.g. regions created after the data was made) become
   a region "Rest of *country*". Border slivers from simplification are ignored: a piece must survive shrinking by
   1/300 of the country's size and be at least 0.5% of its area.
2. **Cities that are regions of their own** (Addis Ababa, Vienna, …) exist only as the region. A region under
   5,000 km² whose mapped towns cover less than half of it is also listed as a city inside itself.
3. **Small countries with no mapped city** (under 5,000 km²) are listed as a city of their own.
4. **Places mapped only as a point** (most towns and villages in Africa have no mapped boundary) get an approximate
   area, marked as such: the land nearer to the place than to any other such place, within a radius from its
   population (about 1.7 km for 10,000 people, 5 km for 100,000; at most 20 km), never over a mapped town, inside
   its region. In Africa this covers cities, towns and villages; elsewhere cities and towns.

5. **Sparse regions get a district level**: a region whose real mapped towns cover less than 30% of it, and that
   has districts in the data (Ethiopia's zones, Kenya's sub-counties, US counties, …), opens onto its districts,
   each with its towns. Parts of the region no district covers become "Rest of *region*".

Cities are placed in the region they lie in (by location, else the nearest region), not by the region code they
carry, which can be out of date.

Before publishing, check the data (about a minute; exits with an error if a file is missing or the site too big):

```powershell
python -P scripts/check_data.py viewer
```

In the browser (with login turned off, i.e. a blank key in `viewer/config.js`), `viewer/dev/smoke.js` walks the main
screens and reports each step: run `(await import("/dev/smoke.js")).start()` in the console, then read
`window.smoke`. It isn't published. `viewer/dev/uicheck.js` checks the layout at the current window size (the map, 3D, walking
with a hint, with the settings panel, with the navigation card) and lists any controls that overlap or run off
screen: `(await import("/dev/uicheck.js")).run()`.

Canada's detailed levels need Python 3 with `pip install osmium shapely`, and a Canada extract (6.5 GB) from
[Geofabrik](https://download.geofabrik.de/north-america/canada.html).

```powershell
python -P scripts/extract.py canada-latest.osm.pbf build viewer
```

This takes about 20 minutes. The first pass filters the extract into `build/`; later runs reuse that unless `--refilter` is passed.
It writes plain files; compress them afterwards with `python -P scripts/pack.py viewer`.

### Optional: offline street map

Build `viewer/tiles/canada.pmtiles` with [Planetiler](https://github.com/onthegomap/planetiler) (Java 21+, about 1 hour, about 9 GB), then mark it ready:

```powershell
java -Xmx3g -jar planetiler.jar --osm_path=canada-latest.osm.pbf --download --output=viewer/tiles/canada.pmtiles
"ready" | Out-File viewer/tiles/canada.pmtiles.ready
```

## License and attribution

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the
[Open Database License](https://opendatacommons.org/licenses/odbl/). The shapes in `viewer/shapes/` and
`viewer/data/` are derived from it and fall under the same license. World shapes are from
[Overture Maps Foundation](https://overturemaps.org) releases (divisions theme; OpenStreetMap-derived, ODbL).
Ground elevation in 3D: [Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/) (Terrarium format), made
from SRTM, GMTED2010, ETOPO1, USGS 3DEP and other public sources; see their
[attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).
Libraries: [MapLibre GL JS](https://maplibre.org/) (BSD-3), [PMTiles](https://github.com/protomaps/PMTiles) (BSD-3),
[Three.js](https://threejs.org/) (MIT), [Supabase JS](https://github.com/supabase/supabase-js) (MIT).
Fonts: Noto Sans glyphs from [OpenMapTiles fonts](https://github.com/openmaptiles/fonts) (OFL).
