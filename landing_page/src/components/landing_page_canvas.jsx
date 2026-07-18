'use client'

import React, { useEffect, useRef, useState } from "react";
import State from "./gpu/state";
import "./landing_page_canvas.css";

const BOROUGH_LABELS = {
    bronx: "Bronx",
    brooklyn: "Brooklyn",
    manhattan: "Manhattan",
    queens: "Queens",
    statenisland: "Staten Island"
};

const BOROUGH_STL_PATHS = {
    bronx: "/boroughs/bronx.stl",
    brooklyn: "/boroughs/brooklyn.stl",
    manhattan: "/boroughs/manhattan.stl",
    queens: "/boroughs/queens.stl",
    statenisland: "/boroughs/staten_island.stl"
};

// Helper to scale STL data
async function fetchSTL(url, scale = 0.0001) {
    const res = await fetch(url);
    if (!res.ok) {
        throw new Error(`Couldn't load ${url} (${res.status})`);
    }
    const buffer = await res.arrayBuffer();
    const dataView = new DataView(buffer);
    const numTriangles = dataView.getUint32(80, true);
    const vertices = new Float32Array(numTriangles * 9);
    let offset = 84, vIndex = 0;
    for (let i = 0; i < numTriangles; i++) {
        offset += 12;
        for (let j = 0; j < 9; j++) {
            vertices[vIndex++] = dataView.getFloat32(offset, true) * scale;
            offset += 4;
        }
        offset += 2;
    }
    return vertices;
}

// Positions an in-scene label over a borough's live screen position each
// frame. Runs inside the render loop directly against the DOM node (via ref)
// rather than through React state, so 5-boroughs-worth of per-frame camera
// tracking doesn't force a re-render 60x/sec.
function updateLabelPosition(el, name, state) {
    if (!el) return;
    if (!name) { el.style.opacity = '0'; return; }
    const pos = state.getBoroughScreenPosition(name);
    if (!pos) { el.style.opacity = '0'; return; }
    const { width, height } = state.getCanvasSize();
    const x = Math.max(60, Math.min(width - 60, pos.x));
    const y = Math.max(50, Math.min(height - 20, pos.y));
    el.style.opacity = '1';
    el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -130%)`;
}

const LandingPageCanvas = () => {
    const canvasRef = useRef(null);
    const engineRef = useRef(null);
    const hoverLabelRef = useRef(null);
    const selectedLabelRef = useRef(null);
    const hoveredNameRef = useRef(null);
    const selectedNameRef = useRef(null);

    const [isLoaded, setIsLoaded] = useState(false);
    const [loadError, setLoadError] = useState(null);
    const [selectedBorough, setSelectedBorough] = useState(null);
    const [hoveredBorough, setHoveredBorough] = useState(null);
    const [units, setUnits] = useState({
        bronx: 4, brooklyn: 8, manhattan: 20, queens: 3, statenisland: 1
    });

    useEffect(() => {
        let animationId;
        let cancelled = false;

        const init = async () => {
            try {
                const entries = await Promise.all(
                    Object.entries(BOROUGH_STL_PATHS).map(async ([name, url]) => [name, await fetchSTL(url)])
                );
                if (cancelled) return;
                const data = Object.fromEntries(entries);

                const state = await State.create(canvasRef.current, data);
                if (cancelled) return;
                engineRef.current = state;

                // Initial camera view. lookFrom() derives yaw/pitch/distance from
                // eye+target so later rotate()/zoom() calls stay consistent.
                state.camera.lookFrom([0, -10, 15], [0, 0, 0]);

                setIsLoaded(true);

                const loop = () => {
                    state.render();
                    updateLabelPosition(hoverLabelRef.current, hoveredNameRef.current, state);
                    updateLabelPosition(selectedLabelRef.current, selectedNameRef.current, state);
                    animationId = requestAnimationFrame(loop);
                };
                loop();
            } catch (err) {
                console.error(err);
                if (!cancelled) setLoadError(err.message || "Something went wrong loading the map.");
            }
        };
        init();
        return () => { cancelled = true; cancelAnimationFrame(animationId); };
    }, []);

    useEffect(() => {
        const handleResize = () => {
            const canvas = canvasRef.current;
            if (canvas && engineRef.current) {
                engineRef.current.resize(canvas.clientWidth, canvas.clientHeight);
            }
        };
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    const handlePointerMove = (e) => {
        if (!engineRef.current) return;
        const state = engineRef.current;

        // Rotate (Left Click), Pan (Right Click)
        if (e.buttons === 1) {
            state.camera.rotate?.(-e.movementX, -e.movementY);
        } else if (e.buttons === 2) {
            state.camera.pan(e.movementX, e.movementY);
        } else {
            // Hover logic
            state.getBoroughAtPointer(e.clientX, e.clientY).then(hovered => {
                Object.keys(units).forEach(n => state.setBoroughScale(n, 1.0));
                if (hovered) state.setBoroughScale(hovered, 1.1);
                if (hoveredNameRef.current !== hovered) {
                    hoveredNameRef.current = hovered;
                    setHoveredBorough(hovered);
                }
            });
        }
    };

    const handleUnitsChange = (borough, rawValue) => {
        // Keep the input free-typing (allow a temporarily empty string) while
        // only pushing valid, non-negative integers to the renderer.
        setUnits(prev => ({ ...prev, [borough]: rawValue === '' ? '' : Number(rawValue) }));
        const parsed = parseInt(rawValue, 10);
        if (!Number.isNaN(parsed) && parsed >= 0) {
            engineRef.current?.setBoroughUnits(borough, parsed);
        }
    };

    const deselect = () => {
        selectedNameRef.current = null;
        setSelectedBorough(null);
    };

    return (
        <div className="landing-wrapper">
            <canvas
                ref={canvasRef}
                className="webgpu-canvas"
                onPointerMove={handlePointerMove}
                onContextMenu={(e) => e.preventDefault()}
                onWheel={(e) => engineRef.current?.camera.zoom(e.deltaY)}
                onClick={async (e) => {
                    const picked = await engineRef.current?.getBoroughAtPointer(e.clientX, e.clientY);
                    selectedNameRef.current = picked;
                    setSelectedBorough(picked);
                }}
            />

            {/* Transient label that follows whatever's under the cursor */}
            <div ref={hoverLabelRef} className="map-label map-label--hover" style={{ opacity: 0 }}>
                {hoveredBorough && hoveredBorough !== selectedBorough && (
                    <>
                        <span className="map-label__name">{BOROUGH_LABELS[hoveredBorough]}</span>
                        <span className="map-label__count">
                            <span className="map-label__dot" />
                            {units[hoveredBorough]} listings
                        </span>
                    </>
                )}
            </div>

            {/* Persistent label anchored to the selected borough */}
            <div ref={selectedLabelRef} className="map-label map-label--selected" style={{ opacity: 0 }}>
                {selectedBorough && (
                    <>
                        <button className="map-label__close" onClick={deselect} aria-label="Deselect">×</button>
                        <span className="map-label__name">{BOROUGH_LABELS[selectedBorough]}</span>
                        <span className="map-label__count">
                            <span className="map-label__dot" />
                            {units[selectedBorough]} listings
                        </span>
                    </>
                )}
            </div>

            {!isLoaded && !loadError && (
                <div className="status-overlay">
                    <div className="status-card">
                        <div className="spinner" />
                        <h3>Loading map</h3>
                        <p>Fetching borough geometry and starting the renderer.</p>
                    </div>
                </div>
            )}
            {loadError && (
                <div className="status-overlay">
                    <div className="status-card error">
                        <h3>Couldn't load the map</h3>
                        <p>{loadError}</p>
                    </div>
                </div>
            )}

            {isLoaded && !loadError && (
                <aside className="ui-panel">
                    <div className="panel-header">
                        <h2>Listing Counts</h2>
                        <span className="panel-badge">DEV</span>
                    </div>
                    {Object.keys(units).map(b => (
                        <div key={b} className={`row ${selectedBorough === b ? 'active' : ''}`}>
                            <label>{BOROUGH_LABELS[b]}</label>
                            <input
                                type="number"
                                min="0"
                                step="1"
                                value={units[b]}
                                onChange={(e) => handleUnitsChange(b, e.target.value)}
                            />
                        </div>
                    ))}
                </aside>
            )}
        </div>
    );
};

export default LandingPageCanvas;