import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
    const errors = [];
    page.on('pageerror', error => {
        console.error(error.message);
        errors.push(error.message);
    });
    await page.setContent(
        '<style>body{margin:0;background:#406f77;font:14px sans-serif}#fixture{position:absolute;inset:0 0 0 auto;width:400px;overflow:auto;transform:translateX(0);background:#172733}button{cursor:pointer}</style><div id="fixture"></div>',
    );
    await page.evaluate(() => {
        const container = document.documentElement;
        window.forecasts = [];
        window.W = {
            broadcast: { emit() {} },
            map: {
                map: {
                    on() {},
                    off() {},
                    getCenter: () => ({ lng: -120 }),
                    getContainer: () => container,
                    latLngToContainerPoint: () => ({ x: 450, y: 430 }),
                    panBy(offset) {
                        window.panned = offset;
                    },
                    fitBounds(points, options) {
                        window.fit = { points, options };
                    },
                },
            },
        };
        class Layer {
            addTo() {
                return this;
            }
            clearLayers() {}
            remove() {}
        }
        class CircleMarker extends Layer {
            constructor(point, options) {
                super();
                this.active = options.radius === 10;
                if (this.active) window.marker = point;
            }
            setLatLng(point) {
                if (this.active) window.marker = point;
            }
            remove() {
                if (this.active) window.marker = null;
            }
        }
        window.L = { CircleMarker, LayerGroup: Layer, Polyline: Layer };
        window.fetch = async input => {
            const url = new URL(input);
            if (url.hostname.endsWith('arcgis.com')) return Response.json({ features: [] });
            const q = url.searchParams;
            const lats = q.get('latitude').split(',');
            if (url.pathname.endsWith('elevation') && window.failTerrain)
                return new Response('', { status: 503 });
            if (url.pathname.endsWith('elevation'))
                return Response.json({
                    elevation: lats.map((_, i) => 400 + 210 * Math.cos(i * 0.25) + 8 * i),
                });
            if (window.failWeather) return new Response('', { status: 429 });
            window.forecasts.push(...lats.map(Number));
            const a = Date.parse(q.get('start_hour') + 'Z'),
                b = Date.parse(q.get('end_hour') + 'Z');
            const time = Array.from(
                { length: (b - a) / 3600000 + 1 },
                (_, i) => a / 1000 + i * 3600,
            );
            const flat = {
                visibility: 20000,
                is_day: 1,
                weather_code: 0,
                precipitation: 0,
                cloud_cover_low: 10,
                cloud_cover_mid: 55,
                cloud_cover_high: 80,
                freezing_level_height: 2800,
            };
            const heights = {
                1000: 150,
                975: 350,
                950: 580,
                925: 790,
                900: 1000,
                850: 1450,
                800: 1920,
                700: 3000,
                600: 4100,
                500: 5600,
            };
            const replies = lats.map((lat, index) => {
                const hourly = { time };
                for (const field of q.get('hourly').split(',')) {
                    const m = field.match(/^(.*)_(\d+)hPa$/);
                    hourly[field] = time.map(t =>
                        !m
                            ? flat[field]
                            : {
                                  geopotential_height: heights[m[2]],
                                  cloud_cover:
                                      (heights[m[2]] > 2000 ? 90 : 15) *
                                      Math.abs(Math.cos(index * 0.7)),
                                  temperature: 16 - heights[m[2]] * 0.005,
                                  wind_speed: 8,
                                  wind_direction: 270,
                              }[m[1]],
                    );
                }
                return { hourly, elevation: 100 };
            });
            return Response.json(replies.length === 1 ? replies[0] : replies);
        };
    });
    const source = readFileSync(process.argv[2] ?? 'dist/plugin.js', 'utf8');
    await page.evaluate(async source => {
        const plugin = await import(
            URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
        );
        window.plugin = new plugin.default({ target: document.querySelector('#fixture') });
    }, source);
    page.setDefaultTimeout(5000);
    const button = name => page.getByRole('button', { name, exact: true });
    for (const location of ['37, -122', '38, -120', '39, -118']) {
        await page.getByLabel('Latitude and longitude').fill(location);
        await button('Add').click();
    }
    await button('Analyze route weather').click();
    const chart = page.locator('.chart-target canvas');
    await chart.waitFor();
    await page.getByText('Middle 55%', { exact: true }).waitFor();
    assert.equal(await page.locator('.band').count(), 3);
    await page.getByText('Cloud layers & route details').click();
    await page.getByLabel('Middle clouds').uncheck();
    await page.getByLabel('Visibility', { exact: true }).check();
    await page.getByLabel('Ceiling proxy').uncheck();
    await page.getByText('Cloud layers & route details').click();
    assert.equal(await page.locator('.band').count(), 3);
    const small = await chart.boundingBox();
    await button('Expand chart').click();
    const wide = await chart.boundingBox();
    console.log('Canvas sizes', small, wide);
    assert.ok(wide.width > 1300 && small.width < 400);
    assert.ok(wide.y + wide.height < 940);
    await page.mouse.move(wide.x + 54 + (wide.width - 68) * 0.25, wide.y + 120);
    await page.waitForFunction(() => window.marker?.lng > -121.2 && window.marker.lng < -120.8);
    const one = await page.evaluate(() => window.marker.lng);
    await page.mouse.move(wide.x + 54 + (wide.width - 68) * 0.26, wide.y + 120);
    await page.waitForFunction(one => window.marker.lng > one, one);
    await page.mouse.click(wide.x + 54 + (wide.width - 68) * 0.75, wide.y + 120);
    await page.waitForFunction(() => window.marker.lng > -119.2 && window.marker.lng < -118.8);
    await button('Show on map').click();
    assert.ok(await page.evaluate(() => window.panned.every(Number.isFinite)));
    assert.ok(
        await page.evaluate(
            () => window.fit.points.length === 2 && window.fit.options.paddingBottomRight[1] > 500,
        ),
    );
    assert.ok(await page.getByText(/terrain samples from/).count());
    await button('Full height').click();
    assert.ok((await chart.boundingBox()).height > wide.height);
    await button('3D corridor').click();
    await page.getByText('3D corridor preview', { exact: true }).waitFor();
    assert.equal(await page.locator('.probe-reading').count(), 3);
    assert.ok(
        await page.evaluate(
            () =>
                window.forecasts.some(lat => lat > 40) &&
                window.forecasts.some(lat => lat < 36),
        ),
    );
    await page.getByLabel('Each side').selectOption({ label: '25 NM' });
    await page.getByText(/25 NM left/).waitFor();
    const three = await chart.boundingBox();
    await page.mouse.click(three.x + three.width * 0.5, three.y + three.height * 0.49);
    await page.waitForFunction(() => window.marker.lng > -120.6 && window.marker.lng < -119.8);
    await page.getByLabel('Tilt').press('ArrowRight');
    await button('2D profile').click();
    await button('Split with map').click();
    await page.locator('.trip-picker button').nth(1).click();
    await page.waitForFunction(() => window.marker?.lng === -118);
    await page.evaluate(() => (window.failWeather = true));
    await button('3D corridor').click();
    await page.getByText(/rate-limited/).waitFor();
    await page.evaluate(() => (window.failWeather = false));
    await button('Retry').click();
    await page.getByText('3D corridor preview', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#fixture canvas').waitFor();
    assert.ok((await chart.boundingBox()).width < 400);
    await button('Expand chart').click();
    await button('Return to planner').click();
    await page.locator('#fixture canvas').waitFor();
    await page.evaluate(() => (window.failTerrain = true));
    await button('Analyze route weather').click();
    await page.getByText(/Terrain uses forecast locations only/).waitFor();
    await page.setViewportSize({ width: 800, height: 600 });
    await button('Expand chart').click();
    await button('Full height').click();
    assert.ok((await chart.boundingBox()).width > 700);
    await page.evaluate(() => window.plugin.$destroy());
    assert.ok(await page.evaluate(() => !window.marker && !document.querySelector('.wf-wide')));
    assert.deepEqual(errors, []);
    console.log(
        'Passed expansion, map sync, corridor, return leg, forecast retry, terrain fallback and cleanup',
    );
} catch (error) {
    console.error(error.stack.slice(-1000));
    process.exitCode = 1;
} finally {
    await browser.close();
}
