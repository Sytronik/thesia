use ndarray::RemoveAxis;
use ndarray::prelude::*;

pub(crate) mod pad;
pub(crate) mod simd;

pub trait Planes<A> {
    fn planes(&self) -> Vec<&[A]>;
}

impl<A, D> Planes<A> for ArrayRef<A, D>
where
    D: Dimension + RemoveAxis,
{
    fn planes(&self) -> Vec<&[A]> {
        self.axis_iter(Axis(0))
            .map(|x| x.to_slice().unwrap())
            .collect()
    }
}
