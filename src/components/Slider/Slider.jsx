import React, { Component } from "react";
import "./slider.css";

import Slider, { createSliderWithTooltip } from "rc-slider";
import "rc-slider/assets/index.css";

const SliderWithTooltip = createSliderWithTooltip(Slider);

const percentFormatter = (v) => {
  return `${v}%`;
};

class CustomSlider extends Component {
  constructor(props) {
    super(props);

    this.onSliderChange = this.onSliderChange.bind(this);
  }

  /** This version of rc-slider has no option to name its handle for screen readers. */
  componentDidMount() {
    const handle = this.ref && this.ref.querySelector('[role="slider"]');
    const { labelLeft, labelRight } = this.props;

    if (handle)
      handle.setAttribute("aria-label", `${labelLeft} to ${labelRight}`);
  }

  onSliderChange(value) {
    this.props.handleChange(value);
  }

  render() {
    return (
      <div
        className="component-slider"
        ref={(ref) => (this.ref = ref)}
        data-label-style={this.props.labelStyle}
      >
        <span className="slider-label slider-label-left font-smallprint hidden show-for-style-inline">
          {this.props.labelLeft}
        </span>
        <SliderWithTooltip
          tipFormatter={percentFormatter}
          className="slider"
          defaultValue={this.props.defaultValue || 50}
          onAfterChange={this.onSliderChange}
        />
        <span className="slider-label slider-label-left font-smallprint hide-for-style-inline">
          {this.props.labelLeft}
        </span>
        <span className="slider-label slider-label-right font-smallprint">
          {this.props.labelRight}
        </span>
      </div>
    );
  }
}

export default CustomSlider;
