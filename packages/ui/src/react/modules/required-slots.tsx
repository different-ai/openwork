import { Component, type ReactNode } from "react"
import type { PartHost } from "./part-host"

type Mark = (name: string, delta: 1 | -1) => void
type MarkerProps = { name: string; mark: Mark; children: ReactNode }

class Slot extends Component<MarkerProps> {
  componentDidMount() { this.props.mark(this.props.name, 1) }
  componentWillUnmount() { this.props.mark(this.props.name, -1) }
  render() { return this.props.children }
}

type Slots = Record<string, ReactNode>
type Checks = {
  host: PartHost
  path: string
  required: readonly string[]
  slots: Slots
  render(slots: Slots): ReactNode
  restore(): ReactNode
}

export class RequiredSlots extends Component<Checks, { failed: boolean }> {
  state = { failed: false }
  private counts = new Map<string, number>()
  private mounted = false
  private queued = false
  private clear?: () => void
  private check = () => {
    this.queued = false
    if (!this.mounted || this.state.failed || this.clear) return
    if (this.props.required.every(name => this.counts.get(name) === 1)) return
    this.clear = this.props.host.fail(this.props.path)
    this.setState({ failed: true })
  }
  private mark: Mark = (name, delta) => {
    this.counts.set(name, (this.counts.get(name) ?? 0) + delta)
    if (this.mounted && !this.queued) {
      this.queued = true
      queueMicrotask(this.check)
    }
  }
  componentDidMount() {
    this.mounted = true
    if (this.state.failed) this.clear = this.props.host.fail(this.props.path)
    else this.check()
  }
  componentDidUpdate() { this.check() }
  componentWillUnmount() {
    this.mounted = false
    this.clear?.()
    this.clear = undefined
  }
  render() {
    if (this.state.failed) return this.props.restore()
    const marked = { ...this.props.slots }
    for (const name of this.props.required) {
      marked[name] = <Slot key={name} name={name} mark={this.mark}>{this.props.slots[name]}</Slot>
    }
    return this.props.render(marked)
  }
}
