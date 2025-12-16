# Hex Life

A hexagonal cellular automaton implementation with interactive controls, pan/zoom, and draw mode.

## Features

- **Hexagonal Grid**: Toroidal (wrapped) hexagonal board with 42 side length
- **Customizable Rules**: Adjust survival and birth rules for Conway's Game of Life variants
- **Interactive Drawing**: Draw mode with toggle, alive, and dead brush modes
- **Pan & Zoom**: Smooth panning and zooming with mouse/touch controls
- **Save/Load**: Export and import patterns in compact binary format
- **Real-time Simulation**: Adjustable simulation speed

## Usage

Open `index.html` in a modern web browser. No build process required.

### Controls

- **Pan**: Click and drag (or touch and drag on mobile)
- **Zoom**: Mouse wheel scroll
- **Draw Mode**: Toggle to enable drawing on the grid
- **Brush Modes**: Cycle through Toggle, Alive, and Dead modes
- **Speed Controls**: Bottom bar buttons to control simulation speed

## File Format

The `.lifehex` format stores:
- Version number
- Board radius
- Survival and birth rule masks
- Cell state as a bitset

## License

Free to use and modify.

