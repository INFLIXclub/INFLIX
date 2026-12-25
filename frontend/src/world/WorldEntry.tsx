import { Component, type ComponentProps } from 'react';
import WorldPanel from './WorldPanel';

// A World render failure must never unmount the watch room or its player.
export default class WorldEntry extends Component<ComponentProps<typeof WorldPanel>> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidUpdate() {
    if (this.state.failed && !this.props.open) this.props.onExited();
  }
  render() {
    if (!this.state.failed) return <WorldPanel {...this.props} />;
    return (
      <section className="world-panel" role="alert">
        <div className="world-welcome">
          <h2>World couldn’t open</h2>
          <div className="world-nav">
            <button onClick={() => this.setState({ failed: false })}>Try again</button>
            <button onClick={this.props.close}>Back to room</button>
          </div>
        </div>
      </section>
    );
  }
}
