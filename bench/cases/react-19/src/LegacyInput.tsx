import { Component } from 'react';

type Props = { label: string };

export class LegacyInput extends Component<Props> {
  focus = () => {
    (this.refs.field as HTMLInputElement).focus();
  };

  render() {
    return (
      <label>
        {this.props.label}
        <input ref="field" />
        <button type="button" onClick={this.focus}>
          Edit {this.props.label.toLowerCase()}
        </button>
      </label>
    );
  }
}
